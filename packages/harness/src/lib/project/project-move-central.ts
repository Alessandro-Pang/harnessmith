import { rmSync } from 'node:fs';
import type { Runtime } from '../../types.js';
import { atomicWrite } from '../filesystem/files.js';
import { centralProjectMemoryRoot } from '../memory/central-store.js';
import { withMemoryLock } from '../memory/memory-lock.js';
import { writeValidated } from '../memory/memory-write.js';
import { resolveProjectMemoryContext } from '../memory/project-memory-context.js';
import {
  bindingPath,
  type ProjectBinding,
  readProjectBinding,
} from '../memory/project-registry-files.js';
import {
  migrationEntries,
  migrationEntryPath,
  migrationSourceDigest,
} from './migration-entries.js';
import type { MoveHooks, ProjectMoveProposal } from './project-move.js';
import { type MoveJournal, sameJsonValue, writeMoveJournal } from './project-move-journal.js';
import {
  movedBinding,
  moveTaskIds,
  rebasedEntries,
  withMoveTaskLocks,
} from './project-move-rebase.js';

function entryPaths(memoryRoot: string, entries: ReturnType<typeof migrationEntries>) {
  return entries.map((entry) => ({
    path: migrationEntryPath(memoryRoot, entry.path),
    content: entry.content,
  }));
}

function restoreCentralTasks(
  runtime: Runtime,
  memoryRoot: string,
  original: ReturnType<typeof migrationEntries>,
  journal: MoveJournal,
): void {
  writeValidated(memoryRoot, entryPaths(memoryRoot, original), console, { rootKind: 'project' });
  writeMoveJournal(runtime, { ...journal, status: 'failed' });
}

export function applyCentralMove(
  runtime: Runtime,
  proposal: ProjectMoveProposal,
  binding: ProjectBinding,
  hooks: MoveHooks,
): void {
  const memoryRoot = resolveProjectMemoryContext(runtime, proposal.oldRoot).memoryRoot;
  withMoveTaskLocks(proposal.oldRoot, memoryRoot, moveTaskIds(memoryRoot, proposal.oldRoot), () => {
    hooks.beforeRebase?.();
    return withMemoryLock(memoryRoot, () => {
      const original = migrationEntries(memoryRoot);
      if (migrationSourceDigest(original) !== proposal.sourceDigest) {
        throw new Error('Project move source changed after proposal');
      }
      const rebased = rebasedEntries(memoryRoot, proposal.oldRoot, proposal.newRoot, true);
      const newBinding = movedBinding(binding, proposal.newRoot);
      const journal: MoveJournal = {
        schemaVersion: 1,
        proposalId: proposal.proposalId,
        status: 'pending',
        proposal,
        oldBinding: binding,
        newBinding,
        sourceDigest: proposal.sourceDigest,
      };
      writeMoveJournal(runtime, journal);
      writeValidated(memoryRoot, entryPaths(memoryRoot, rebased), console, { rootKind: 'project' });
      const rebasedDigest = migrationSourceDigest(rebased);
      writeMoveJournal(runtime, { ...journal, rebasedDigest });
      hooks.beforeBindingPublish?.();
      try {
        atomicWrite(
          bindingPath(runtime.stateRoot, proposal.newRoot),
          `${JSON.stringify(newBinding, null, 2)}\n`,
          0o600,
        );
      } catch (error) {
        restoreCentralTasks(runtime, memoryRoot, original, journal);
        throw error;
      }
      hooks.afterBindingPublish?.();
      try {
        rmSync(bindingPath(runtime.stateRoot, proposal.oldRoot), { force: true });
      } catch (error) {
        rmSync(bindingPath(runtime.stateRoot, proposal.newRoot), { force: true });
        restoreCentralTasks(runtime, memoryRoot, original, journal);
        throw error;
      }
      writeMoveJournal(runtime, { ...journal, status: 'complete', rebasedDigest });
    });
  });
}

/**
 * Forward recovery after a hard exit. The caller already holds the old/new
 * checkout locks. Rebase is idempotent (already-rebased and foreign Tasks are
 * preserved), so partial writes converge without losing other checkouts.
 */
export function recoverCentralMove(runtime: Runtime, journal: MoveJournal) {
  const proposal = journal.proposal;
  const memoryRoot = centralProjectMemoryRoot(runtime, journal.oldBinding.projectId);
  return withMoveTaskLocks(
    proposal.oldRoot,
    memoryRoot,
    moveTaskIds(memoryRoot, proposal.oldRoot),
    () =>
      withMemoryLock(memoryRoot, () => {
        const oldBinding = readProjectBinding(runtime.stateRoot, proposal.oldRoot);
        const newBinding = readProjectBinding(runtime.stateRoot, proposal.newRoot);
        if (oldBinding && !sameJsonValue(oldBinding, journal.oldBinding)) {
          throw new Error('Move journal old binding does not match the registry');
        }
        if (newBinding && !sameJsonValue(newBinding, journal.newBinding)) {
          throw new Error('Move journal new binding does not match the registry');
        }
        if (!oldBinding && !newBinding) {
          throw new Error('Move bindings are missing; cannot recover deterministically');
        }
        const rebased = rebasedEntries(memoryRoot, proposal.oldRoot, proposal.newRoot, true);
        writeValidated(memoryRoot, entryPaths(memoryRoot, rebased), console, {
          rootKind: 'project',
        });
        if (!newBinding) {
          atomicWrite(
            bindingPath(runtime.stateRoot, proposal.newRoot),
            `${JSON.stringify(journal.newBinding, null, 2)}\n`,
            0o600,
          );
        }
        if (oldBinding) rmSync(bindingPath(runtime.stateRoot, proposal.oldRoot), { force: true });
        writeMoveJournal(runtime, {
          ...journal,
          status: 'complete',
          rebasedDigest: migrationSourceDigest(rebased),
        });
        return { ...proposal, action: 'moved' as const };
      }),
  );
}
