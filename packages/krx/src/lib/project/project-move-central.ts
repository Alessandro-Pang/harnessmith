import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { sameCanonicalPath } from '@kyrbis/shared/filesystem/path';
import type { Runtime } from '../../types.js';
import { withMemoryLock } from '../filesystem/locking/memory-lock.js';
import { writeValidated } from '../memory/core/memory-write.js';
import {
  centralProjectMemoryRoot,
  centralProjectTaskRoot,
  readCentralProjectRecord,
  readCentralStoreManifest,
} from '../memory/project/central-store.js';
import { publishProjectBinding, removeProjectBinding } from '../memory/project/project-binding.js';
import { resolveProjectMemoryContext } from '../memory/project/project-memory-context.js';
import {
  type ProjectBinding,
  readProjectBinding,
} from '../memory/project/project-registry-files.js';
import {
  projectionLinkState,
  readProjectionRecord,
  removeProjectionRecord,
} from '../memory/project/projection-record.js';
import {
  type MemoryTreeEntry,
  memoryEntryPath,
  memoryTreeDigest,
  memoryTreeEntries,
} from './memory-entries.js';
import type { MoveHooks, ProjectMoveProposal } from './project-move.js';
import { type MoveJournal, sameJsonValue, writeMoveJournal } from './project-move-journal.js';
import {
  movedBinding,
  moveTaskIds,
  rebasedEntries,
  withMoveTaskLocks,
} from './project-move-rebase.js';
import { createProjectProjection } from './project-projection.js';

function entryPaths(memoryRoot: string, entries: MemoryTreeEntry[]) {
  return entries.map((entry) => ({
    path: memoryEntryPath(memoryRoot, entry.path),
    content: entry.content,
  }));
}

function restoreCentralTasks(
  runtime: Runtime,
  taskRoot: string,
  original: MemoryTreeEntry[],
  journal: MoveJournal,
): void {
  if (original.length > 0) {
    writeValidated(taskRoot, entryPaths(taskRoot, original), console, { rootKind: 'task' });
  }
  writeMoveJournal(runtime, { ...journal, status: 'failed' });
}

/**
 * Recovery and apply must prove the live central store still belongs to the
 * journal identity. A missing or foreign store is never (re)created here.
 */
function assertCentralStoreIdentity(runtime: Runtime, journal: MoveJournal): string {
  const { oldBinding, proposal } = journal;
  const memoryRoot = centralProjectMemoryRoot(runtime, oldBinding.projectId);
  const manifest = readCentralStoreManifest(runtime);
  const record = readCentralProjectRecord(runtime, oldBinding.projectId);
  if (
    !manifest ||
    manifest.storeId !== oldBinding.storeId ||
    record?.projectId !== oldBinding.projectId ||
    proposal.storeId !== manifest.storeId ||
    !sameCanonicalPath(proposal.targetMemoryRoot, memoryRoot) ||
    !sameCanonicalPath(
      proposal.targetTaskRoot,
      centralProjectTaskRoot(runtime, oldBinding.projectId),
    ) ||
    !existsSync(memoryRoot)
  ) {
    throw new Error('Central store identity does not match the move journal');
  }
  return memoryRoot;
}

/**
 * Converge the projection after a rebind: the old checkout must not keep an
 * unmanageable link or record, and a source projection is recreated at the new
 * checkout. Occupied old content is never deleted. Idempotent across recovery.
 */
function convergeProjection(runtime: Runtime, journal: MoveJournal, memoryRoot: string): void {
  const { oldRoot, newRoot } = journal.proposal;
  const state = projectionLinkState(runtime, journal.oldBinding, memoryRoot);
  if (state === 'conflict') {
    throw new Error('Projection identity conflict during project move');
  }
  if (state === 'valid') {
    unlinkSync(join(oldRoot, '.agent-docs'));
  }
  const record = readProjectionRecord(runtime.stateRoot, oldRoot);
  if (record) {
    if (
      record.projectId !== journal.oldBinding.projectId ||
      record.storeId !== journal.oldBinding.storeId
    ) {
      throw new Error('Projection record identity conflict during project move');
    }
    removeProjectionRecord(runtime.stateRoot, oldRoot);
  }
  if (journal.projection) {
    createProjectProjection(runtime, newRoot);
  }
}

export function applyCentralMove(
  runtime: Runtime,
  proposal: ProjectMoveProposal,
  binding: ProjectBinding,
  hooks: MoveHooks,
): void {
  const memoryRoot = proposal.targetMemoryRoot;
  const taskRoot = proposal.targetTaskRoot;
  const projection = projectionLinkState(runtime, binding, memoryRoot) === 'valid';
  withMoveTaskLocks(proposal.oldRoot, taskRoot, moveTaskIds(taskRoot, proposal.oldRoot), () => {
    hooks.beforeRebase?.();
    return withMemoryLock(memoryRoot, () => {
      // Re-verify the context inside the central owning lock.
      const context = resolveProjectMemoryContext(runtime, proposal.oldRoot);
      if (
        context.resolution !== 'bound' ||
        !context.binding ||
        !sameJsonValue(context.binding, binding) ||
        !sameCanonicalPath(context.memoryRoot, memoryRoot)
      ) {
        throw new Error('Project move context changed after proposal');
      }
      // Only the independent Task store carries checkout identity; the managed
      // schema 2 Memory root is keyed by the stable projectId and stays intact.
      const original = existsSync(taskRoot) ? memoryTreeEntries(taskRoot) : [];
      if (memoryTreeDigest(original) !== proposal.sourceDigest) {
        throw new Error('Project move source changed after proposal');
      }
      const newBinding = movedBinding(binding, proposal.newRoot);
      const rebased = existsSync(taskRoot)
        ? rebasedEntries(taskRoot, proposal.oldRoot, proposal.newRoot, true, {
            oldWorkspaceId: binding.workspaceId,
            newWorkspaceId: newBinding.workspaceId,
          })
        : [];
      const journal: MoveJournal = {
        schemaVersion: 2,
        proposalId: proposal.proposalId,
        status: 'pending',
        proposal,
        oldBinding: binding,
        newBinding,
        sourceDigest: proposal.sourceDigest,
        projection,
      };
      writeMoveJournal(runtime, journal);
      if (rebased.length > 0) {
        writeValidated(taskRoot, entryPaths(taskRoot, rebased), console, { rootKind: 'task' });
      }
      const rebasedDigest = memoryTreeDigest(rebased);
      writeMoveJournal(runtime, { ...journal, rebasedDigest });
      hooks.beforeBindingPublish?.();
      try {
        publishProjectBinding(runtime.stateRoot, newBinding);
      } catch (error) {
        restoreCentralTasks(runtime, taskRoot, original, journal);
        throw error;
      }
      hooks.afterBindingPublish?.();
      try {
        removeProjectBinding(runtime.stateRoot, proposal.oldRoot, binding);
      } catch (error) {
        try {
          removeProjectBinding(runtime.stateRoot, proposal.newRoot, newBinding);
        } catch {
          // Recovery converges from the pending journal.
        }
        restoreCentralTasks(runtime, taskRoot, original, journal);
        throw error;
      }
      convergeProjection(runtime, journal, memoryRoot);
      writeMoveJournal(runtime, { ...journal, status: 'complete', rebasedDigest });
    });
  });
}

/**
 * Forward recovery after a hard exit. The caller already holds the old/new
 * checkout locks; the central Memory lock is the same domain regular project
 * transactions use. Rebase is idempotent (already-rebased and foreign Tasks
 * are preserved), so partial writes converge without losing other checkouts.
 */
export function recoverCentralMove(runtime: Runtime, journal: MoveJournal) {
  const proposal = journal.proposal;
  const memoryRoot = assertCentralStoreIdentity(runtime, journal);
  const taskRoot = proposal.targetTaskRoot;
  return withMoveTaskLocks(
    proposal.oldRoot,
    taskRoot,
    moveTaskIds(taskRoot, proposal.oldRoot),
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
        const rebased = existsSync(taskRoot)
          ? rebasedEntries(taskRoot, proposal.oldRoot, proposal.newRoot, true, {
              oldWorkspaceId: journal.oldBinding.workspaceId,
              newWorkspaceId: journal.newBinding.workspaceId,
            })
          : [];
        if (rebased.length > 0) {
          writeValidated(taskRoot, entryPaths(taskRoot, rebased), console, {
            rootKind: 'task',
          });
        }
        if (!newBinding) {
          publishProjectBinding(runtime.stateRoot, journal.newBinding);
        }
        if (oldBinding) {
          removeProjectBinding(runtime.stateRoot, proposal.oldRoot, journal.oldBinding);
        }
        convergeProjection(runtime, journal, memoryRoot);
        writeMoveJournal(runtime, {
          ...journal,
          status: 'complete',
          rebasedDigest: memoryTreeDigest(rebased),
        });
        return { ...proposal, action: 'moved' as const };
      }),
  );
}
