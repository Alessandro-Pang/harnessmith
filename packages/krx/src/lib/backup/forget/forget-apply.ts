import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Runtime } from '../../../types.js';
import { forgetProfileEntry, readProfileEntry } from '../../memory/profile/profile-store.js';
import type { SqliteConnection } from '../../memory/storage/driver/contracts.js';
import type { MemoryNamespace } from '../../memory/storage/memory-identity.js';
import { readDocumentRow } from '../../memory/storage/storage-rows.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import { postApplyInvalidation } from '../sync/records/sync-record-write.js';
import { validSyncDigest } from '../sync/sync-contract.js';
import { controlIdFor } from '../sync/sync-controls.js';
import { triggerSyncTestFault } from '../sync/sync-test-faults.js';
import {
  cleanRebuildableCopies,
  cleanSyncBase,
  deleteRecord,
  scrubRecord,
} from './forget-apply-write.js';
import {
  type ForgetJournal,
  journalIdentityMatches,
  journalTargetsFor,
  normalizeForgetRequest,
  readForgetJournal,
  writeForgetJournal,
} from './forget-journal.js';
import { type ForgetPlan, type ForgetTargetRequest, planForget } from './forget-plan.js';
import { conflictError, prepareCrashReplay } from './forget-replay.js';
import { buildTombstones } from './forget-tombstones.js';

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

/** The plan does not retain the raw request; targets carry the authorized identities. */
function planRequestFromTargets(plan: ForgetPlan): ForgetTargetRequest {
  return {
    memoryIds: plan.targets
      .filter((target) => target.kind === 'record' && target.memoryId)
      .map((target) => target.memoryId as string),
    profileKeys: plan.targets
      .filter((target) => target.kind === 'profile' && target.profileKey)
      .map((target) => target.profileKey as string),
  };
}

function forgetTarget(
  runtime: Runtime,
  root: string,
  db: SqliteConnection,
  target: ForgetPlan['targets'][number],
  controls: ReturnType<typeof buildTombstones>['controls'],
  controlDigest: string,
  proposalId: string,
  now: string,
): void {
  if (target.kind === 'profile') {
    const profileKey = target.profileKey as string;
    const entry = readProfileEntry(db, profileKey);
    forgetProfileEntry(db, profileKey, now, {
      controlId: controlIdFor({
        namespace: 'global',
        memoryId: profileKey,
        contentDigest: target.contentDigest as string,
      }),
      proposalId,
      controlDigest,
      contentDigest: target.contentDigest as string,
      parentContentDigest: entry?.parent_content_digest ?? null,
      deletedAt: now,
    });
    return;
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
}

function executeForget(
  runtime: Runtime,
  plan: ForgetPlan,
  root: string,
  db: SqliteConnection,
  now: string,
  proposalId: string,
  prior?: ForgetJournal,
): ForgetResult {
  const { controls, profileControls, controlDigest } = buildTombstones(db, plan, now);
  const forgottenKeys: string[] = [...(prior?.forgottenKeys ?? [])];
  const journalBase = {
    schemaVersion: 2 as const,
    proposalId,
    scope: plan.scope,
    projectId: plan.projectId,
    targetMemoryRoot: plan.targetMemoryRoot,
    request: prior?.request ?? normalizeForgetRequest(planRequestFromTargets(plan)),
    targets: prior?.targets ?? journalTargetsFor(plan),
  };
  for (const target of plan.targets) {
    if (!target.found || forgottenKeys.includes(target.key)) continue;
    forgetTarget(runtime, root, db, target, controls, controlDigest, proposalId, now);
    // Real crash window: the delete committed but progress is not yet durable.
    triggerSyncTestFault('forget-target-deleted');
    forgottenKeys.push(target.key);
    // Progress is durable after every target: a crash leaves a pending journal
    // that names exactly what is already cleaned.
    writeForgetJournal(runtime.stateRoot, {
      ...journalBase,
      status: 'pending',
      forgottenKeys: [...forgottenKeys],
      updatedAt: now,
    });
    triggerSyncTestFault('forget-target-committed');
  }
  cleanSyncBase(runtime, plan, forgottenKeys);
  postApplyInvalidation(runtime, { scope: plan.scope, projectId: plan.projectId }, []);
  cleanRebuildableCopies(runtime, plan);
  writeForgetJournal(runtime.stateRoot, {
    ...journalBase,
    status: 'committed',
    forgottenKeys,
    updatedAt: now,
  });
  return {
    proposalId,
    status: 'complete',
    forgottenKeys,
    // On replay, prior progress already names tombstoned identities; the fresh
    // controls only cover targets deleted in this run, so the two never overlap.
    tombstones: controls.length + profileControls.length + (prior?.forgottenKeys.length ?? 0),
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
  // Strict proposal identity before any journal path is derived.
  if (!validSyncDigest(proposalId)) throw new Error('Invalid forget proposal ID');
  const plan = planForget(runtime, projectRoot, request);
  if (plan.proposalId === proposalId) {
    if (plan.conflicts.length > 0) throw conflictError(plan.conflicts);
    writeForgetJournal(runtime.stateRoot, {
      schemaVersion: 2,
      proposalId,
      status: 'pending',
      scope: plan.scope,
      projectId: plan.projectId,
      targetMemoryRoot: plan.targetMemoryRoot,
      request: normalizeForgetRequest(request),
      targets: journalTargetsFor(plan),
      forgottenKeys: [],
      updatedAt: now,
    });
    return executeForget(runtime, plan, root, db, now, proposalId);
  }
  // Replay: only a journal describing exactly this scope/request/target set
  // may resume; a committed journal never extends to different targets.
  const journal = readForgetJournal(runtime.stateRoot, proposalId);
  if (!journal) {
    throw new Error('Forget proposal is stale, changed, or no longer applicable');
  }
  if (!journalIdentityMatches(journal, plan, request)) {
    throw new Error('Forget journal identity does not match the request or targets');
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
  // Pending crash replay: prove deleted targets against the durable journal and
  // matching tombstones, adopt their canonical keys, then finish the cleanup.
  const prior = prepareCrashReplay(runtime, plan, root, db, now, proposalId, journal);
  return executeForget(runtime, plan, root, db, now, proposalId, prior);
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
