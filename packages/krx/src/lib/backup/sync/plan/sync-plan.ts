import type { Runtime } from '../../../../types.js';
import { calendarDate } from '../../../filesystem/calendar-date.js';
import {
  assertProjectMemoryContextWritable,
  resolveProjectMemoryContext,
} from '../../../memory/project/project-memory-context.js';
import { canonicalJsonString, sha256Text } from '../../../memory/storage/canonical-json.js';
import { openStorageDb } from '../../../memory/storage/storage-db.js';
import { StorageFailureError } from '../../../memory/storage/storage-errors.js';
import { detectStorageLayout } from '../../../memory/storage/storage-layout.js';
import { resolveProjectRoot } from '../../../workspace/project-snapshot.js';
import {
  type BackupResourceContent,
  type InspectedBackup,
  inspectProjectBackup,
} from '../../bundle/backup-contract.js';
import { writeSyncStaging } from '../apply/sync-staging.js';
import { syncJournalFor, writeSyncJournal } from '../records/sync-journal.js';
import { readSyncBase } from '../sync-base.js';
import {
  maximumSyncDurableBytes,
  maximumSyncProposalBytes,
  maximumSyncResources,
  type SyncConflict,
  type SyncProposal,
  syncBaseDigest,
  syncStagingDigest,
} from '../sync-contract.js';
import { syncIdentityConflicts } from './sync-matrix.js';
import { type LocalState, planBundleRecords, readLocalState } from './sync-plan-records.js';

export interface DetailedSyncPlan {
  proposal: SyncProposal;
  inspected: InspectedBackup;
  staged: BackupResourceContent[];
}

interface SyncTarget {
  root: string | null;
  memoryRoot: string;
  projectId: string | null;
  storeId: string | null;
  workspaceId: string | null;
  conflicts: SyncConflict[];
}

function resolveSyncTarget(
  runtime: Runtime,
  inspected: InspectedBackup,
  projectRoot: string | undefined,
): SyncTarget {
  if (inspected.manifest.scope === 'global') {
    if (projectRoot) throw new Error('Global sync does not take --project');
    return {
      root: null,
      memoryRoot: runtime.memoryHome,
      projectId: null,
      storeId: null,
      workspaceId: null,
      conflicts: [],
    };
  }
  if (!projectRoot) throw new Error('Project sync requires --project');
  const root = resolveProjectRoot(projectRoot);
  const context = resolveProjectMemoryContext(runtime, root);
  assertProjectMemoryContextWritable(context);
  if (context.resolution !== 'bound' || !context.binding) {
    throw new Error(
      'Sync requires an initialized central project Memory context; use restore for a new project',
    );
  }
  return {
    root,
    memoryRoot: context.memoryRoot,
    projectId: context.projectId,
    storeId: context.storeId,
    workspaceId: context.workspaceId,
    conflicts: syncIdentityConflicts(runtime, inspected, root),
  };
}

function assertSyncLayout(memoryRoot: string, scope: 'project' | 'global'): void {
  const layout = detectStorageLayout(memoryRoot);
  if (
    layout === 'legacy' ||
    layout === 'occupied' ||
    (scope === 'project' && layout !== 'managed')
  ) {
    throw new StorageFailureError(
      layout === 'legacy' ? 'storage-inconsistent' : 'layout-occupied',
      `Sync target is not a managed schema 2 layout: ${memoryRoot}`,
    );
  }
}

export function planBackupSyncDetailed({
  runtime,
  bundleRoot,
  projectRoot,
}: {
  runtime: Runtime;
  bundleRoot: string;
  projectRoot?: string;
}): DetailedSyncPlan {
  const inspected = inspectProjectBackup(bundleRoot);
  const scope = inspected.manifest.scope;
  const target = resolveSyncTarget(runtime, inspected, projectRoot);
  assertSyncLayout(target.memoryRoot, scope);
  const base = readSyncBase(runtime.stateRoot, scope, target.projectId ?? undefined);
  // A fresh global device has an absent root: local state is empty and apply
  // initializes the managed layout inside the owning transaction.
  const layout = detectStorageLayout(target.memoryRoot);
  const db =
    layout === 'managed' ? openStorageDb(target.memoryRoot, { readOnly: true }) : undefined;
  let plan: ReturnType<typeof planBundleRecords>;
  try {
    const local: LocalState = db
      ? readLocalState(db, scope, target.projectId, base)
      : { documents: new Map(), profiles: new Map(), base };
    plan = planBundleRecords(inspected, local, db);
  } finally {
    db?.close();
  }
  const conflicts = [...target.conflicts, ...plan.conflicts];
  if (plan.records.length > maximumSyncResources) {
    conflicts.push({ path: target.memoryRoot, reasonCode: 'sync-budget-exceeded' });
  }
  if (plan.staged.reduce((sum, resource) => sum + resource.bytes, 0) > maximumSyncDurableBytes) {
    conflicts.push({ path: target.memoryRoot, reasonCode: 'sync-budget-exceeded' });
  }
  const proposal: SyncProposal = {
    schemaVersion: 2,
    action: 'sync',
    proposalId: '',
    bundleId: inspected.manifest.bundleId,
    bundleDigest: inspected.manifest.bundleDigest,
    sourceDigest: inspected.manifest.sourceDigest,
    scope,
    sourceProjectId: inspected.manifest.project?.projectId ?? null,
    projectId: target.projectId,
    storeId: target.storeId,
    workspaceId: target.workspaceId,
    provider: 'local-bundle',
    rootKind: scope === 'project' ? 'central-project' : 'global-personal',
    targetProjectRoot: target.root,
    targetMemoryRoot: target.memoryRoot,
    stagingDigest: syncStagingDigest(plan.staged.map(({ path, sha256 }) => ({ path, sha256 }))),
    baseDigest: syncBaseDigest(base),
    expiresOn: calendarDate(runtime),
    records: plan.records,
    controls: plan.controls,
    conflicts,
    excludedResources: plan.excludedResources,
  };
  proposal.proposalId = sha256Text(canonicalJsonString({ ...proposal, proposalId: '' }));
  if (
    Buffer.byteLength(`${JSON.stringify(proposal, null, 2)}\n`, 'utf8') > maximumSyncProposalBytes
  ) {
    throw new Error(
      `Sync proposal exceeds the ${maximumSyncProposalBytes} byte staging budget; at most ${maximumSyncResources} records are supported`,
    );
  }
  return { proposal, inspected, staged: plan.staged };
}

function stageAndJournal(
  runtime: Runtime,
  plan: DetailedSyncPlan,
  bundleRoot: string,
): SyncProposal {
  writeSyncStaging(runtime.stateRoot, plan.proposal, plan.staged, bundleRoot);
  writeSyncJournal(
    runtime.stateRoot,
    syncJournalFor(plan.proposal, plan.proposal.conflicts.length > 0 ? 'conflict' : 'pending'),
  );
  return plan.proposal;
}

/** Read-only plan for memory; staging and the pending journal live in state. */
export function planProjectBackupSync(options: {
  runtime: Runtime;
  bundleRoot: string;
  projectRoot: string;
}): SyncProposal {
  return stageAndJournal(options.runtime, planBackupSyncDetailed(options), options.bundleRoot);
}

export function planGlobalBackupSync(options: {
  runtime: Runtime;
  bundleRoot: string;
}): SyncProposal {
  return stageAndJournal(options.runtime, planBackupSyncDetailed(options), options.bundleRoot);
}
