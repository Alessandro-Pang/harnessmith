import type { Runtime } from '../../../../types.js';
import { openStorageDb } from '../../../memory/storage/storage-db.js';
import type { DetailedSyncPlan } from '../plan/sync-plan.js';
import { readSyncJournal, syncJournalFor, writeSyncJournal } from '../records/sync-journal.js';
import { postApplyInvalidation } from '../records/sync-record-write.js';
import { mutateSyncBase, withAppliedBase } from '../sync-base.js';
import type { SyncBaseEntry, SyncProposal, SyncResourceProposal } from '../sync-contract.js';
import { triggerSyncTestFault } from '../sync-test-faults.js';
import { assertRecordsCommitted } from '../sync-verify.js';
import { readSyncStagedProposal } from './sync-staging.js';

export interface SyncOutcome {
  plan: DetailedSyncPlan;
  proposal: SyncProposal;
  targets: SyncResourceProposal[];
  appliedKeys: string[];
  finalizationError?: unknown;
}

export function baseEntryForRecord(record: SyncResourceProposal): SyncBaseEntry {
  return {
    key: record.key,
    kind: record.kind,
    memoryId: record.memoryId,
    profileKey: record.profileKey,
    namespace: record.namespace,
    typedIdentity: record.typedIdentity,
    contentDigest: record.remoteDigest,
    parentContentDigest: record.parentDigest,
    resourcePath: record.resourcePath,
  };
}

/**
 * Finalize the applied base only after records committed (design §3.6.4).
 * Published base is never touched here. Errors are contained so the owning
 * transaction never rolls durable content back; the same proposal can safely
 * retry finalization, and replay only verifies plus finalises.
 */
export function finalizeSyncApply(
  runtime: Runtime,
  proposal: SyncProposal,
  appliedRecords: readonly SyncResourceProposal[],
): { error?: unknown } {
  const appliedKeys = appliedRecords.map((record) => record.key);
  try {
    mutateSyncBase(runtime.stateRoot, proposal.scope, proposal.projectId ?? undefined, (base) => {
      const entries: Record<string, SyncBaseEntry> = { ...base?.applied?.entries };
      for (const record of appliedRecords) {
        entries[record.key] = baseEntryForRecord(record);
      }
      const sorted: Record<string, SyncBaseEntry> = {};
      for (const key of Object.keys(entries).sort()) {
        const entry = entries[key];
        if (entry) sorted[key] = entry;
      }
      triggerSyncTestFault('before-base-committed');
      return withAppliedBase(base, proposal.scope, proposal.targetProjectRoot, proposal.projectId, {
        bundleId: proposal.bundleId,
        sourceDigest: proposal.sourceDigest,
        bundleDigest: proposal.bundleDigest,
        appliedAt: new Date().toISOString(),
        entries: sorted,
      });
    });
    // Invalidation is a required idempotent stage: it must succeed before the
    // journal may claim complete, so any crash leaves a recoverable
    // records-committed journal instead of a completed one with stale indexes.
    postApplyInvalidation(runtime, proposal, appliedRecords);
    writeSyncJournal(
      runtime.stateRoot,
      syncJournalFor(proposal, 'complete', appliedKeys, proposal.controls !== null),
    );
    return {};
  } catch (error) {
    try {
      writeSyncJournal(
        runtime.stateRoot,
        syncJournalFor(proposal, 'records-committed', appliedKeys, proposal.controls !== null),
      );
    } catch {
      // Journal unavailable: recovery re-verifies committed records from staging.
    }
    return { error };
  }
}

/** Bundle/source/target identity is immutable across a recovery replan. */
function recoveryIdentityBound(proposal: SyncProposal, stagedProposal: SyncProposal): boolean {
  return (
    proposal.bundleId === stagedProposal.bundleId &&
    proposal.bundleDigest === stagedProposal.bundleDigest &&
    proposal.sourceDigest === stagedProposal.sourceDigest &&
    proposal.sourceProjectId === stagedProposal.sourceProjectId &&
    proposal.targetProjectRoot === stagedProposal.targetProjectRoot &&
    proposal.targetMemoryRoot === stagedProposal.targetMemoryRoot &&
    proposal.stagingDigest === stagedProposal.stagingDigest
  );
}

/**
 * Recover a proposal whose records committed but whose base did not advance.
 * Recovery proves the committed records still match the staged digests and
 * that the current bundle/target identity is exactly the original one, then
 * finalises the base without rewriting any body or re-ingesting controls.
 */
export function recoverFinalization(
  runtime: Runtime,
  plan: DetailedSyncPlan,
  proposalId: string,
): SyncOutcome | undefined {
  const journal = readSyncJournal(runtime.stateRoot, proposalId);
  if (!journal) return undefined;
  if (journal.status === 'rollback-incomplete' || journal.status === 'validation-failed') {
    throw new Error(
      `Sync journal is ${journal.status}; automated recovery is unsupported; inspect the staging and journal before retrying`,
    );
  }
  if (journal.status !== 'records-committed') return undefined;
  const stagedProposal = readSyncStagedProposal(runtime.stateRoot, proposalId);
  const matches =
    journal.bundleId === stagedProposal.bundleId &&
    journal.bundleDigest === stagedProposal.bundleDigest &&
    journal.sourceDigest === stagedProposal.sourceDigest &&
    journal.sourceProjectId === stagedProposal.sourceProjectId &&
    journal.targetProjectRoot === stagedProposal.targetProjectRoot &&
    journal.targetMemoryRoot === stagedProposal.targetMemoryRoot &&
    journal.stagingDigest === stagedProposal.stagingDigest &&
    journal.expiresOn === stagedProposal.expiresOn;
  if (!matches) throw new Error('Sync journal identity does not match the staged proposal');
  if (!recoveryIdentityBound(plan.proposal, stagedProposal)) {
    throw new Error('Sync recovery identity does not match the current bundle or target');
  }
  const committed = stagedProposal.records.filter((record) =>
    journal.appliedKeys.includes(record.key),
  );
  const root = plan.proposal.targetMemoryRoot;
  const db = openStorageDb(root, { readOnly: true });
  try {
    assertRecordsCommitted(db, root, committed);
  } finally {
    db.close();
  }
  const finalization = finalizeSyncApply(runtime, stagedProposal, committed);
  return {
    plan,
    proposal: stagedProposal,
    targets: committed,
    appliedKeys: journal.appliedKeys,
    ...finalization,
  };
}
