import { existsSync } from 'node:fs';
import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Io, Runtime } from '../../../types.js';
import { writeValidated } from '../../memory/core/memory-write.js';
import { resolveProjectMemoryContext } from '../../memory/project/project-memory-context.js';
import { withProjectMemoryTransaction } from '../../project/project-memory.js';
import type { SyncResourceProposal } from './sync-contract.js';
import { finalizeSyncProposal, recoverFinalization, type SyncOutcome } from './sync-finalize.js';
import {
  readCompletedSync,
  readSyncJournal,
  syncJournalFor,
  writeSyncJournal,
} from './sync-journal.js';
import { type DetailedSyncPlan, planProjectBackupSyncDetailed } from './sync-plan.js';
import { readSyncStaging, saveSyncPreImages } from './sync-staging.js';
import { triggerSyncTestFault } from './sync-test-faults.js';
import {
  assertNonAllowlistUnchanged,
  assertSyncPreCommitBoundary,
  assertSyncTargetsApplied,
  snapshotMemoryFiles,
  syncInitializationAllowlist,
} from './sync-verify.js';

export interface BackupSyncResult {
  proposalId: string;
  projectId: string;
  workspaceId: string;
  appliedPaths: string[];
  alreadyPresentPaths: string[];
  localAheadPaths: string[];
  status: 'complete';
}

function commitSyncTargets(
  runtime: Runtime,
  plan: DetailedSyncPlan,
  targets: SyncResourceProposal[],
  staged: Map<string, string>,
  io: Io,
  before: Map<string, string>,
): { postCommitError?: unknown } {
  const { proposal } = plan;
  const targetPaths = new Set(targets.map((resource) => resource.targetPath));
  writeSyncJournal(runtime.stateRoot, syncJournalFor(proposal, 'pending'));
  try {
    assertSyncPreCommitBoundary(proposal.targetMemoryRoot, before, targetPaths);
    saveSyncPreImages(
      runtime.stateRoot,
      proposal.proposalId,
      targets.map((resource) => ({ relPath: resource.path, targetPath: resource.targetPath })),
    );
    if (targets.length > 0) {
      writeValidated(
        proposal.targetMemoryRoot,
        targets.map((resource) => ({
          path: resource.targetPath,
          content: staged.get(resource.path) as string,
        })),
        io,
        { rootKind: 'project' },
      );
    }
  } catch (error) {
    const status = String(error).includes('rollback was incomplete')
      ? 'rollback-incomplete'
      : 'validation-failed';
    writeSyncJournal(runtime.stateRoot, syncJournalFor(proposal, status));
    throw error;
  }
  try {
    triggerSyncTestFault('verify-sync-targets');
    assertSyncTargetsApplied(
      targets.map((resource) => ({ relPath: resource.path, targetPath: resource.targetPath })),
      staged,
    );
    assertNonAllowlistUnchanged(
      proposal.targetMemoryRoot,
      before,
      new Set([...targetPaths, ...syncInitializationAllowlist(proposal.targetMemoryRoot, before)]),
    );
  } catch (error) {
    // Content is already durable; never roll initialization back from under it.
    // Record the applied paths so later audit/recovery knows exactly what landed.
    try {
      writeSyncJournal(
        runtime.stateRoot,
        syncJournalFor(
          proposal,
          'partially-applied',
          targets.map((resource) => resource.path),
        ),
      );
    } catch {
      // Journal unavailable: recovery re-verifies applied content from staging.
    }
    return { postCommitError: error };
  }
  return {};
}

function applyWithinLock(
  runtime: Runtime,
  bundleRoot: string,
  projectRoot: string,
  proposalId: string,
  io: Io,
  before: Map<string, string>,
): SyncOutcome {
  const plan = planProjectBackupSyncDetailed({ runtime, bundleRoot, projectRoot });
  const { proposal } = plan;
  // Project-level identity conflicts are reported even when the recomputed
  // proposal drifted, because re-planning cannot resolve alias ownership.
  const identityConflict = proposal.conflicts.some(
    (conflict) =>
      conflict.reasonCode === 'project-identity-conflict' ||
      conflict.reasonCode === 'remote-alias-conflict',
  );
  const requestedJournal =
    proposal.proposalId !== proposalId ? readSyncJournal(runtime.stateRoot, proposalId) : undefined;
  // A partially-applied proposal re-validates identity inside recovery; let that
  // guard run rather than pre-empting it with the drifted-plan conflict gate.
  const recoveryRevalidatesIdentity = requestedJournal?.status === 'partially-applied';
  if (
    proposal.conflicts.length > 0 &&
    (proposal.proposalId === proposalId || (identityConflict && !recoveryRevalidatesIdentity))
  ) {
    writeSyncJournal(runtime.stateRoot, syncJournalFor(proposal, 'conflict'));
    throw new Error(
      `Sync has conflicts: ${proposal.conflicts
        .map((conflict) => `${conflict.path} (${conflict.reasonCode})`)
        .join(', ')}`,
    );
  }
  const completed =
    proposal.proposalId === proposalId
      ? undefined
      : readCompletedSync(runtime.stateRoot, proposal, proposalId);
  const terminal =
    completed !== undefined &&
    proposal.conflicts.length === 0 &&
    proposal.resources.every(
      (resource) => resource.action === 'already-present' || resource.action === 'local-ahead',
    );
  if (proposal.proposalId !== proposalId) {
    if (terminal) {
      return {
        plan,
        proposal,
        targets: [],
        ...finalizeSyncProposal(runtime, proposal, plan.inspected, []),
      };
    }
    if (requestedJournal?.status === 'conflict') {
      throw new Error(
        `Sync proposal was planned with conflicts: ${requestedJournal.conflicts
          .map((conflict) => `${conflict.path} (${conflict.reasonCode})`)
          .join(', ')}`,
      );
    }
    const recovered = recoverFinalization(runtime, plan, proposalId, plan.inspected);
    if (recovered) return recovered;
    throw new Error('Sync proposal is stale, changed, or no longer applicable');
  }
  let staged: Map<string, string>;
  try {
    staged = readSyncStaging(runtime.stateRoot, proposal);
  } catch (error) {
    writeSyncJournal(runtime.stateRoot, syncJournalFor(proposal, 'validation-failed'));
    throw error;
  }
  const targets = proposal.resources.filter(
    (resource) => resource.action === 'create' || resource.action === 'update-fast-forward',
  );
  const committed = commitSyncTargets(runtime, plan, targets, staged, io, before);
  if (committed.postCommitError !== undefined) {
    return { plan, proposal, targets, finalizationError: committed.postCommitError };
  }
  return {
    plan,
    proposal,
    targets,
    ...finalizeSyncProposal(runtime, proposal, plan.inspected, targets),
  };
}

/**
 * Proposal-first durable apply: recompute every identity inside the Memory
 * owning lock, commit allowlist entries through one writeValidated, prove
 * independently that nothing outside the allowlist changed, then finalize
 * base/binding/journal without ever rolling initialization back from under
 * durable content. Postcommit failures stay retryable with the same proposal.
 */
export function applyProjectBackupSync({
  runtime,
  bundleRoot,
  projectRoot,
  proposalId,
  io = console,
}: {
  runtime: Runtime;
  bundleRoot: string;
  projectRoot: string;
  proposalId: string;
  io?: Io;
}): BackupSyncResult {
  assertRuntimeCanMutate(runtime);
  // The allowlist baseline is the memory content BEFORE root initialization,
  // so initialization itself can never silently rewrite existing files.
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  const before = existsSync(context.memoryRoot)
    ? snapshotMemoryFiles(context.memoryRoot)
    : new Map<string, string>();
  const outcome = withProjectMemoryTransaction(runtime, projectRoot, () =>
    applyWithinLock(runtime, bundleRoot, projectRoot, proposalId, io, before),
  );
  if (outcome.finalizationError !== undefined) {
    throw new Error(
      `Sync content was applied, but finalization failed: ${String(outcome.finalizationError)}; retry the same proposal to complete finalization`,
      {
        cause: outcome.finalizationError instanceof Error ? outcome.finalizationError : undefined,
      },
    );
  }
  const binding = outcome.binding;
  if (!binding) throw new Error('Sync finalization did not produce a project binding');
  return {
    proposalId,
    projectId: binding.projectId,
    workspaceId: binding.workspaceId,
    appliedPaths: outcome.targets.map((resource) => resource.path),
    alreadyPresentPaths: outcome.proposal.resources
      .filter((resource) => resource.action === 'already-present')
      .map((resource) => resource.path),
    localAheadPaths: outcome.proposal.resources
      .filter((resource) => resource.action === 'local-ahead')
      .map((resource) => resource.path),
    status: 'complete',
  };
}
