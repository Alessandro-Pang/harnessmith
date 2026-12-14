import { sha256Prefixed as sha256Text } from '@kyrbis/shared/text/sha256';
import type { Runtime } from '../../../types.js';
import { calendarDate } from '../../filesystem/calendar-date.js';
import {
  centralProjectMemoryRoot,
  centralProjectTaskRoot,
} from '../../memory/project/central-store.js';
import {
  assertProjectMemoryContextWritable,
  resolveProjectMemoryContext,
} from '../../memory/project/project-memory-context.js';
import { canonicalJsonString } from '../../memory/storage/canonical-json.js';
import type { MemoryNamespace } from '../../memory/storage/memory-identity.js';
import { resolveProjectRoot } from '../../workspace/project-snapshot.js';
import {
  type BackupResourceContent,
  type InspectedBackup,
  inspectProjectBackup,
} from '../bundle/backup-contract.js';
import type { SyncControlsProposal, SyncTypedIdentity } from '../sync/sync-contract.js';
import { planRecordRestore } from './restore-plan-records.js';
import type { RestoreResourceProposal, RestoreTransferPlan } from './restore-plan-shared.js';
import { planWorkStateRestore } from './restore-plan-work-state.js';

export interface RestoreRecordProposal {
  key: string;
  kind: 'record' | 'profile';
  memoryId: string | null;
  profileKey: string | null;
  namespace: MemoryNamespace | null;
  typedIdentity: SyncTypedIdentity | null;
  resourcePath: string;
  bodyPath: string | null;
  resourceSha256: string;
  bodySha256: string | null;
  remoteDigest: string;
  parentDigest: string | null;
  localDigest: string | null;
  action: 'create' | 'already-present' | 'conflict';
  conflictReason?: string;
}

export interface BackupRestoreProposal {
  schemaVersion: 2;
  action: 'restore';
  kind: 'records' | 'work-state';
  proposalId: string;
  bundleId: string;
  bundleDigest: string;
  sourceDigest: string;
  scope: 'project' | 'global';
  sourceProjectId: string | null;
  targetProjectRoot: string | null;
  targetMemoryRoot: string;
  /** Independent Task store root when the proposal carries Task resources. */
  targetTaskRoot?: string | null;
  expiresOn: string;
  records: RestoreRecordProposal[];
  controls: SyncControlsProposal | null;
  resources: RestoreResourceProposal[];
  conflicts: Array<{ path: string; reasonCode: string }>;
  /** Disclosed when the bundle carries no deletion controls (design §4.6). */
  revivalDisclosure: string | null;
}

export interface DetailedRestorePlan {
  proposal: BackupRestoreProposal;
  inspected: InspectedBackup;
  entries: Array<{ path: string; content: string }>;
  durable: Array<{ source: BackupResourceContent; targetPath: string }>;
  transfers: RestoreTransferPlan[];
  handoffs: Array<{ path: string; content: string; title: string; taskId: string }>;
  staged: BackupResourceContent[];
}

const recordRoles = new Set(['durable', 'closed-history', 'sensitive-history']);

function bundleHasRecords(inspected: InspectedBackup): boolean {
  return inspected.resources.some(
    (resource) =>
      (recordRoles.has(resource.role) &&
        (resource.path.startsWith('records/') || resource.path.startsWith('content/'))) ||
      resource.role === 'profile' ||
      resource.role === 'deletion-controls',
  );
}

function bundleHasWorkState(inspected: InspectedBackup): boolean {
  return inspected.resources.some(
    (resource) =>
      resource.role === 'transfer-brief' ||
      /^_archive\/\d{4}\/\d{2}\/closed-tasks\//.test(resource.path),
  );
}

export function planProjectBackupRestoreDetailed({
  runtime,
  bundleRoot,
  projectRoot,
}: {
  runtime: Runtime;
  bundleRoot: string;
  projectRoot: string;
}): DetailedRestorePlan {
  const inspected = inspectProjectBackup(bundleRoot);
  if (inspected.manifest.scope === 'global') {
    throw new Error('Global bundles restore through backup restore --global');
  }
  const root = resolveProjectRoot(projectRoot);
  const expiresOn = calendarDate(runtime);
  const context = resolveProjectMemoryContext(runtime, root);
  assertProjectMemoryContextWritable(context);
  const projectId = context.projectId ?? inspected.manifest.project?.projectId ?? '';
  const memoryRoot = context.binding
    ? context.memoryRoot
    : centralProjectMemoryRoot(runtime, projectId);
  const taskRoot = centralProjectTaskRoot(runtime, projectId);
  const hasRecords = bundleHasRecords(inspected);
  const hasWorkState = bundleHasWorkState(inspected);
  if (!hasRecords) {
    return planWorkStateRestore(runtime, inspected, root, taskRoot, expiresOn);
  }
  const recordPlan = planRecordRestore(runtime, inspected, root, memoryRoot, expiresOn);
  if (!hasWorkState) return recordPlan;
  // A schema 2 project carries both Memory records and an independent file-based
  // Task store; the bundle restores both. Work-state resource proposals join the
  // record proposal so the dry-run, conflicts and proposalId cover the whole bundle.
  const workStatePlan = planWorkStateRestore(runtime, inspected, root, taskRoot, expiresOn);
  const proposal = recordPlan.proposal;
  proposal.resources = workStatePlan.proposal.resources;
  proposal.conflicts = [...proposal.conflicts, ...workStatePlan.proposal.conflicts];
  // A combined proposal targets two roots; the journal must be able to verify a
  // Task-root replay against it without mistaking the Memory root for the Task root.
  proposal.targetTaskRoot = taskRoot;
  proposal.proposalId = sha256Text(canonicalJsonString({ ...proposal, proposalId: '' }));
  return {
    ...recordPlan,
    entries: workStatePlan.entries,
    transfers: workStatePlan.transfers,
    handoffs: [],
  };
}

export function planGlobalBackupRestoreDetailed({
  runtime,
  bundleRoot,
}: {
  runtime: Runtime;
  bundleRoot: string;
}): DetailedRestorePlan {
  const inspected = inspectProjectBackup(bundleRoot);
  if (inspected.manifest.scope !== 'global') {
    throw new Error('Global restore requires a global bundle');
  }
  if (!bundleHasRecords(inspected)) {
    throw new Error('Global restore requires record resources');
  }
  return planRecordRestore(runtime, inspected, null, runtime.memoryHome, calendarDate(runtime));
}
