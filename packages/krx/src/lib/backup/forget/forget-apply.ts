import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Runtime } from '../../../types.js';
import { forgetProfileEntry } from '../../memory/profile/profile-store.js';
import { backupRegistryRoot } from '../../memory/project/project-registry-files.js';
import { canonicalJsonFile } from '../../memory/storage/canonical-json.js';
import type { SqliteConnection } from '../../memory/storage/driver/contracts.js';
import type { MemoryNamespace } from '../../memory/storage/memory-identity.js';
import { readDocumentRow } from '../../memory/storage/storage-rows.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import {
  canonicalDeletionControls,
  type DeletionControlEntry,
  type DeletionControlsFile,
  deletionControlDigest,
} from '../bundle/backup-contract.js';
import { postApplyInvalidation } from '../sync/records/sync-record-write.js';
import {
  cleanCompletedStaging,
  cleanSyncBase,
  deleteRecord,
  scrubRecord,
} from './forget-apply-write.js';
import { type ForgetPlan, type ForgetTargetRequest, planForget } from './forget-plan.js';

/**
 * Explicit forget apply (design §4.6, WP7 T07-03). Sensitive DB/body content is
 * first scrubbed through the public writeValidated path (crash-safe), then the
 * scrubbed row/body are removed and an authorized non-body tombstone is kept
 * in deletion_controls so later sync/restore cannot resurrect the identity.
 * Derived Core/index/cache/staging and sync base entries are cleaned; old
 * checkouts, Git history and remote copies are never touched.
 */
export interface ForgetResult {
  proposalId: string;
  status: 'complete';
  forgottenKeys: string[];
  tombstones: number;
  unerasable: string[];
}

interface ForgetJournal {
  schemaVersion: 2;
  proposalId: string;
  status: 'pending' | 'committed';
  forgottenKeys: string[];
  updatedAt: string;
}

function forgetJournalPath(stateRoot: string, proposalId: string): string {
  const hex = proposalId.slice('sha256:'.length);
  return join(backupRegistryRoot(stateRoot), 'forget', `${hex}.json`);
}

function writeForgetJournal(stateRoot: string, journal: ForgetJournal): void {
  const path = forgetJournalPath(stateRoot, journal.proposalId);
  assertSafePath(backupRegistryRoot(stateRoot), path);
  atomicWrite(path, canonicalJsonFile(journal), 0o600);
}

function readForgetJournal(stateRoot: string, proposalId: string): ForgetJournal | undefined {
  const path = forgetJournalPath(stateRoot, proposalId);
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, 'utf8')) as ForgetJournal;
}

function buildTombstones(
  db: SqliteConnection,
  plan: ForgetPlan,
  now: string,
): { controls: DeletionControlEntry[]; controlDigest: string } {
  const controls: DeletionControlEntry[] = [];
  for (const target of plan.targets) {
    if (target.kind !== 'record' || !target.found) continue;
    const row = readDocumentRow(db, target.memoryId as string);
    if (!row) continue;
    controls.push({
      namespace: target.namespace as MemoryNamespace,
      memoryId: target.memoryId as string,
      typedIdentity: {
        type: row.type as DeletionControlEntry['typedIdentity']['type'],
        kind: row.kind as DeletionControlEntry['typedIdentity']['kind'],
      },
      ...(row.parent_content_digest ? { parentContentDigest: row.parent_content_digest } : {}),
      contentDigest: target.contentDigest as string,
      deletedAt: now,
    });
  }
  const file: DeletionControlsFile = {
    format: 'kyrbis-deletion-controls',
    schemaVersion: 2,
    kind: 'deletion-controls',
    controls: canonicalDeletionControls(controls),
    controlDigest: '',
  };
  file.controlDigest = deletionControlDigest(file);
  return { controls, controlDigest: file.controlDigest };
}

function executeForget(
  runtime: Runtime,
  plan: ForgetPlan,
  root: string,
  db: SqliteConnection,
  now: string,
  proposalId: string,
): ForgetResult {
  const { controls, controlDigest } = buildTombstones(db, plan, now);
  const forgottenKeys: string[] = [];
  for (const target of plan.targets) {
    if (!target.found) continue;
    if (target.kind === 'profile') {
      forgetProfileEntry(db, target.profileKey as string, now);
      forgottenKeys.push(target.key);
      continue;
    }
    const memoryId = target.memoryId as string;
    const namespace = target.namespace as MemoryNamespace;
    const parentDigest = readDocumentRow(db, memoryId)?.parent_content_digest ?? null;
    scrubRecord(root, db, memoryId, now);
    deleteRecord(
      root,
      db,
      runtime,
      memoryId,
      namespace,
      target.contentDigest as string,
      parentDigest,
      controls.find((control) => control.memoryId === memoryId)?.typedIdentity ?? {
        type: 'finding',
        kind: 'distilled',
      },
      controlDigest,
      proposalId,
      now,
    );
    forgottenKeys.push(target.key);
  }
  cleanSyncBase(runtime, plan, forgottenKeys);
  postApplyInvalidation(runtime, { scope: plan.scope, projectId: plan.projectId }, []);
  cleanCompletedStaging(runtime, plan);
  writeForgetJournal(runtime.stateRoot, {
    schemaVersion: 2,
    proposalId,
    status: 'committed',
    forgottenKeys,
    updatedAt: now,
  });
  return {
    proposalId,
    status: 'complete',
    forgottenKeys,
    tombstones: controls.length,
    unerasable: plan.unerasable,
  };
}

function applyWithinLock(
  runtime: Runtime,
  projectRoot: string | undefined,
  request: ForgetTargetRequest,
  proposalId: string,
  root: string,
  db: SqliteConnection,
  now: string,
): ForgetResult {
  const plan = planForget(runtime, projectRoot, request);
  if (plan.proposalId === proposalId) {
    if (plan.conflicts.length > 0) {
      throw new Error(
        `Forget has conflicts: ${plan.conflicts
          .map((conflict) => `${conflict.path} (${conflict.reasonCode})`)
          .join(', ')}`,
      );
    }
    writeForgetJournal(runtime.stateRoot, {
      schemaVersion: 2,
      proposalId,
      status: 'pending',
      forgottenKeys: [],
      updatedAt: now,
    });
    return executeForget(runtime, plan, root, db, now, proposalId);
  }
  // Replay: a pending journal whose targets are already gone only finalises.
  const journal = readForgetJournal(runtime.stateRoot, proposalId);
  if (!journal) {
    throw new Error('Forget proposal is stale, changed, or no longer applicable');
  }
  if (journal.status === 'committed') {
    return {
      proposalId,
      status: 'complete',
      forgottenKeys: journal.forgottenKeys,
      tombstones: 0,
      unerasable: plan.unerasable,
    };
  }
  if (plan.targets.some((target) => target.found)) {
    throw new Error('Forget replay found targets still present; recovery-required');
  }
  cleanSyncBase(runtime, plan, journal.forgottenKeys);
  writeForgetJournal(runtime.stateRoot, { ...journal, status: 'committed', updatedAt: now });
  return {
    proposalId,
    status: 'complete',
    forgottenKeys: journal.forgottenKeys,
    tombstones: 0,
    unerasable: plan.unerasable,
  };
}

export function applyForget({
  runtime,
  projectRoot,
  request,
  proposalId,
}: {
  runtime: Runtime;
  projectRoot?: string;
  request: ForgetTargetRequest;
  proposalId: string;
}): ForgetResult {
  assertRuntimeCanMutate(runtime);
  return withStorageTransaction(runtime, projectRoot ?? 'global', ({ root, db, now }) =>
    applyWithinLock(runtime, projectRoot, request, proposalId, root, db, now),
  );
}
