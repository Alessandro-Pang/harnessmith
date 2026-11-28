import type { Runtime } from '../../../types.js';
import { ensureProjectBinding } from '../../memory/project/project-binding.js';
import type { ProjectBinding } from '../../memory/project/project-registry-files.js';
import type { InspectedBackup } from '../bundle/backup-contract.js';
import { type SyncProposal, type SyncResourceProposal, syncPreImageDir } from './sync-contract.js';
import {
  nextSyncBase,
  readSyncBase,
  readSyncJournal,
  syncJournalFor,
  writeSyncBase,
  writeSyncJournal,
} from './sync-journal.js';
import { syncIdentityConflicts } from './sync-matrix.js';
import type { DetailedSyncPlan } from './sync-plan.js';
import { readSyncStagedProposal, readSyncStaging, saveSyncBasePreImage } from './sync-staging.js';
import { triggerSyncTestFault } from './sync-test-faults.js';
import { assertSyncTargetsApplied } from './sync-verify.js';

export interface SyncOutcome {
  plan: DetailedSyncPlan;
  /** Proposal the result reports: recomputed, or the recovered original. */
  proposal: SyncProposal;
  targets: SyncResourceProposal[];
  binding?: ProjectBinding;
  finalizationError?: unknown;
}

/**
 * Postcommit finalization (base, binding, complete journal). Errors are
 * contained so the owning transaction never rolls initialization back from
 * under durable content; the same proposal can safely retry finalization.
 */
export function finalizeSyncProposal(
  runtime: Runtime,
  proposal: SyncProposal,
  inspected: InspectedBackup,
  targets: SyncResourceProposal[],
): { binding?: ProjectBinding; error?: unknown } {
  const targetPaths = targets.map((resource) => resource.path);
  try {
    writeSyncJournal(runtime.stateRoot, syncJournalFor(proposal, 'partially-applied', targetPaths));
    saveSyncBasePreImage(
      runtime.stateRoot,
      proposal.proposalId,
      readSyncBase(runtime.stateRoot, proposal.targetProjectRoot),
    );
    writeSyncBase(
      runtime.stateRoot,
      nextSyncBase(readSyncBase(runtime.stateRoot, proposal.targetProjectRoot), proposal),
    );
    triggerSyncTestFault('ensure-project-binding');
    const binding = ensureProjectBinding({
      stateRoot: runtime.stateRoot,
      projectRoot: proposal.targetProjectRoot,
      projectId: inspected.manifest.project.projectId,
      remoteUrls: inspected.manifest.project.remoteAliases,
      identityHint: inspected.manifest.project,
    });
    writeSyncJournal(runtime.stateRoot, syncJournalFor(proposal, 'complete', targetPaths));
    return { binding };
  } catch (error) {
    try {
      writeSyncJournal(
        runtime.stateRoot,
        syncJournalFor(proposal, 'partially-applied', targetPaths),
      );
    } catch {
      // Journal unavailable: recovery re-verifies applied content from staging.
    }
    return { error };
  }
}

/** Bundle/source/target identity is immutable across a recovery replan. */
function recoveryIdentityBound(
  proposal: SyncProposal,
  stagedProposal: SyncProposal,
  inspected: InspectedBackup,
): boolean {
  return (
    proposal.bundleId === stagedProposal.bundleId &&
    proposal.bundleDigest === stagedProposal.bundleDigest &&
    proposal.sourceDigest === stagedProposal.sourceDigest &&
    proposal.sourceProjectId === stagedProposal.sourceProjectId &&
    proposal.targetProjectRoot === stagedProposal.targetProjectRoot &&
    proposal.targetMemoryRoot === stagedProposal.targetMemoryRoot &&
    proposal.stagingDigest === stagedProposal.stagingDigest &&
    inspected.manifest.bundleId === stagedProposal.bundleId &&
    inspected.manifest.bundleDigest === stagedProposal.bundleDigest &&
    inspected.manifest.sourceDigest === stagedProposal.sourceDigest &&
    inspected.manifest.project.projectId === stagedProposal.sourceProjectId
  );
}

/**
 * Recover a proposal whose content committed but whose finalization did not
 * complete. The staged proposal is the durable record of the original apply;
 * recovery proves the applied content still matches staging and that the
 * current bundle/target identity is exactly the original one before writing.
 */
export function recoverFinalization(
  runtime: Runtime,
  plan: DetailedSyncPlan,
  proposalId: string,
  inspected: InspectedBackup,
): SyncOutcome | undefined {
  const journal = readSyncJournal(runtime.stateRoot, proposalId);
  if (!journal) return undefined;
  // Unsupported tamper/rollback states must stay visible: never let a later
  // recovery or a generic "stale" mask them. Pre-images are the recovery path.
  if (journal.status === 'rollback-incomplete' || journal.status === 'validation-failed') {
    throw new Error(
      `Sync journal is ${journal.status}; automated recovery is unsupported and pre-images are retained at ${syncPreImageDir(runtime.stateRoot, proposalId)}`,
    );
  }
  if (journal.status !== 'pending' && journal.status !== 'partially-applied') {
    return undefined;
  }
  const { proposal } = plan;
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
  if (stagedProposal.conflicts.length > 0) {
    throw new Error(
      `Sync journal reports a conflicted proposal; recover manually from the pre-images at ${syncPreImageDir(runtime.stateRoot, proposalId)}`,
    );
  }
  const staged = readSyncStaging(runtime.stateRoot, stagedProposal);
  const targets = stagedProposal.resources.filter(
    (resource) => resource.action === 'create' || resource.action === 'update-fast-forward',
  );
  try {
    assertSyncTargetsApplied(
      targets.map((resource) => ({ relPath: resource.path, targetPath: resource.targetPath })),
      staged,
    );
  } catch (error) {
    if (journal.status === 'pending') {
      // Nothing proves this proposal ever committed; the plan drifted.
      throw new Error('Sync proposal is stale, changed, or no longer applicable');
    }
    throw new Error(
      `Sync journal reports applied content that no longer matches staging; pre-images retained at ${syncPreImageDir(runtime.stateRoot, proposalId)}: ${String(error)}`,
    );
  }
  // A conflicted current plan can never be bypassed through recovery: once
  // committed content is proven, resource conflicts still block every
  // finalization write. Identity conflicts are re-validated authoritatively below.
  const resourceConflicts = proposal.conflicts.filter(
    (conflict) =>
      conflict.reasonCode !== 'project-identity-conflict' &&
      conflict.reasonCode !== 'remote-alias-conflict',
  );
  if (resourceConflicts.length > 0) {
    throw new Error(
      `Sync has conflicts: ${resourceConflicts
        .map((conflict) => `${conflict.path} (${conflict.reasonCode})`)
        .join(', ')}`,
    );
  }
  // Resource actions may legitimately change on replan after a partial apply,
  // but bundle/source/target identity is immutable: never finalize content
  // committed from one bundle under another bundle's identity or binding.
  if (!recoveryIdentityBound(proposal, stagedProposal, inspected)) {
    throw new Error('Sync recovery identity does not match the current bundle or target');
  }
  const conflicts = syncIdentityConflicts(runtime, inspected, proposal.targetProjectRoot);
  if (conflicts.length > 0) {
    throw new Error(
      `Sync has conflicts: ${conflicts
        .map((conflict) => `${conflict.path} (${conflict.reasonCode})`)
        .join(', ')}`,
    );
  }
  const finalization = finalizeSyncProposal(runtime, stagedProposal, inspected, targets);
  return { plan, proposal: stagedProposal, targets, ...finalization };
}
