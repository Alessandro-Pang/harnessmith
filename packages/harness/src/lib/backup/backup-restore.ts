import { basename, join } from 'node:path';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Io, Runtime } from '../../types.js';
import { parseFrontmatter } from '../documentation/frontmatter.js';
import { calendarDate } from '../filesystem/calendar-date.js';
import { escapeCoreLabel, upsertCoreReference } from '../memory/memory-core.js';
import { readMemoryDocument } from '../memory/memory-path.js';
import { writeValidated } from '../memory/memory-write.js';
import type { ProjectBinding } from '../memory/project-registry-files.js';
import { withProjectMemoryTransaction } from '../project/project-memory.js';
import { ensureProjectBinding } from './identity.js';
import {
  readCompletedRestore,
  writeCompletedRestore,
  writePendingRestore,
} from './restore-journal.js';
import {
  type BackupRestoreProposal,
  type DetailedRestorePlan,
  planProjectBackupRestoreDetailed,
  restoredMemoryReference,
} from './restore-plan.js';
import { transferredTaskEntries } from './task-restore.js';

export function planProjectBackupRestore(options: {
  runtime: Runtime;
  bundleRoot: string;
  projectRoot: string;
}): BackupRestoreProposal {
  return planProjectBackupRestoreDetailed(options).proposal;
}

export interface BackupRestoreResult {
  proposalId: string;
  projectId: string;
  workspaceId: string;
  importedPaths: string[];
  alreadyPresentPaths: string[];
  taskIds: string[];
}

function assertNoRestoreConflicts(proposal: BackupRestoreProposal): void {
  if (proposal.conflicts.length > 0) {
    throw new Error(
      `Restore has conflicts: ${proposal.conflicts
        .map((conflict) => `${conflict.path} (${conflict.reasonCode})`)
        .join(', ')}`,
    );
  }
}

function applyRestoreContent(
  runtime: Runtime,
  plan: DetailedRestorePlan,
  memoryRoot: string,
  io: Io,
): void {
  const corePath = join(memoryRoot, 'core.md');
  let core = readMemoryDocument(corePath);
  const entries = [...plan.entries];
  for (const durable of plan.durable) {
    const reference = restoredMemoryReference(memoryRoot, durable.targetPath);
    const metadataTitle = parseFrontmatter(durable.source.content).get('title');
    const title =
      typeof metadataTitle === 'string' ? metadataTitle : basename(durable.source.path, '.md');
    core = upsertCoreReference(
      core,
      'Distilled Memory',
      `- ${escapeCoreLabel(title)}；${reference}`,
      reference,
      calendarDate(runtime),
    );
  }
  for (const transfer of plan.transfers) {
    if (transfer.action === 'already-present') continue;
    const restored = transferredTaskEntries(
      runtime,
      plan.proposal.targetProjectRoot,
      transfer.brief,
      transfer.taskId,
      core,
      memoryRoot,
    );
    entries.push(...restored.entries);
    core = restored.core;
  }
  // Handoffs are written after the new Tasks exist so their replace
  // snapshots never reference an orphan task.
  for (const handoff of plan.handoffs) {
    const reference = restoredMemoryReference(memoryRoot, handoff.path);
    core = upsertCoreReference(
      core,
      'Recent Handoffs',
      `- ${escapeCoreLabel(handoff.title)}；task: ${escapeCoreLabel(handoff.taskId)}；${reference}`,
      reference,
      calendarDate(runtime),
    );
    entries.push({ path: handoff.path, content: handoff.content });
  }
  if (entries.length > 0 || core !== readMemoryDocument(corePath)) {
    entries.push({ path: corePath, content: core });
  }
  if (entries.length > 0) writeValidated(memoryRoot, entries, io, { rootKind: 'project' });
}

export function applyProjectBackupRestore({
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
}): BackupRestoreResult {
  assertRuntimeCanMutate(runtime);
  const plan = withProjectMemoryTransaction(runtime, projectRoot, ({ memoryRoot }) => {
    const plan = planProjectBackupRestoreDetailed({ runtime, bundleRoot, projectRoot });
    if (plan.proposal.proposalId !== proposalId) {
      // The content may already be applied while binding/journal finalization
      // failed. Only a journal that still matches this exact bundle and target
      // may resume finalization; it never re-authorizes content writes.
      const journal = readCompletedRestore(runtime.stateRoot, plan.proposal, proposalId);
      if (!journal) {
        throw new Error('Restore proposal is stale, changed, or no longer applicable');
      }
      assertNoRestoreConflicts(plan.proposal);
      if (!plan.proposal.resources.every((resource) => resource.action === 'already-present')) {
        throw new Error('Restore proposal is stale, changed, or no longer applicable');
      }
      return plan;
    }
    assertNoRestoreConflicts(plan.proposal);
    writePendingRestore(runtime.stateRoot, plan.proposal);
    applyRestoreContent(runtime, plan, memoryRoot, io);
    return plan;
  });

  let binding: ProjectBinding;
  try {
    binding = ensureProjectBinding({
      stateRoot: runtime.stateRoot,
      projectRoot: plan.proposal.targetProjectRoot,
      projectId: plan.proposal.sourceProjectId,
      remoteUrls: plan.inspected.manifest.project.remoteAliases,
      identityHint: plan.inspected.manifest.project,
    });
    writeCompletedRestore(runtime.stateRoot, { ...plan.proposal, proposalId });
  } catch (error) {
    throw new Error(`Restore content was applied, but finalization failed: ${String(error)}`, {
      cause: error instanceof Error ? error : undefined,
    });
  }
  return {
    proposalId,
    projectId: binding.projectId,
    workspaceId: binding.workspaceId,
    importedPaths: plan.proposal.resources
      .filter((resource) => resource.action === 'create')
      .map((resource) => resource.targetPath),
    alreadyPresentPaths: plan.proposal.resources
      .filter((resource) => resource.action === 'already-present')
      .map((resource) => resource.targetPath),
    taskIds: plan.transfers.map((transfer) => transfer.taskId),
  };
}
