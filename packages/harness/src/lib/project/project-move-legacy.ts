import { renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Runtime } from '../../types.js';
import { atomicWrite } from '../filesystem/files.js';
import { withMemoryLock } from '../memory/memory-lock.js';
import { snapshotDirectoryIdentity, writeValidated } from '../memory/memory-write.js';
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
import { type MoveJournal, writeMoveJournal } from './project-move-journal.js';
import { rollbackLegacyMove, sameDirectoryIdentity } from './project-move-legacy-rollback.js';
import {
  movedBinding,
  moveTaskIds,
  rebasedEntries,
  withMoveTaskLocks,
} from './project-move-rebase.js';

export function quarantinePathFor(proposal: ProjectMoveProposal): string {
  return join(
    proposal.oldRoot,
    `.agent-docs.move-quarantine-${proposal.proposalId.replace(/[^a-zA-Z0-9]/g, '')}`,
  );
}

export function entryPaths(memoryRoot: string, entries: ReturnType<typeof migrationEntries>) {
  return entries.map((entry) => ({
    path: migrationEntryPath(memoryRoot, entry.path),
    content: entry.content,
  }));
}

export function quarantineSourceAndComplete(
  runtime: Runtime,
  journal: MoveJournal,
  oldMemory: string,
  quarantinePath: string,
  rebasedDigest: string,
  hooks: MoveHooks,
): void {
  const sourceIdentity = snapshotDirectoryIdentity(oldMemory);
  renameSync(oldMemory, quarantinePath);
  hooks.afterSourceQuarantine?.();
  if (sameDirectoryIdentity(snapshotDirectoryIdentity(quarantinePath), sourceIdentity)) {
    rmSync(quarantinePath, { recursive: true, force: true });
  }
  writeMoveJournal(runtime, { ...journal, status: 'complete', rebasedDigest });
}

export function applyLegacyMove(
  runtime: Runtime,
  proposal: ProjectMoveProposal,
  binding: ProjectBinding,
  hooks: MoveHooks,
): void {
  const oldMemory = join(proposal.oldRoot, '.agent-docs');
  const newMemory = join(proposal.newRoot, '.agent-docs');
  const quarantinePath = quarantinePathFor(proposal);
  withMoveTaskLocks(proposal.oldRoot, oldMemory, moveTaskIds(oldMemory), () => {
    hooks.beforeRebase?.();
    return withMemoryLock(oldMemory, () => {
      const original = migrationEntries(oldMemory);
      if (migrationSourceDigest(original) !== proposal.sourceDigest) {
        throw new Error('Project move source changed after proposal');
      }
      const rebased = rebasedEntries(oldMemory, proposal.oldRoot, proposal.newRoot, false);
      const rebasedPaths = entryPaths(newMemory, rebased);
      const newBinding = movedBinding(binding, proposal.newRoot);
      const journal: MoveJournal = {
        schemaVersion: 1,
        proposalId: proposal.proposalId,
        status: 'pending',
        proposal,
        oldBinding: binding,
        newBinding,
        sourceDigest: proposal.sourceDigest,
        quarantinePath,
      };
      writeMoveJournal(runtime, journal);
      return withMemoryLock(
        newMemory,
        (state) => {
          const rootIdentity = state.rootExisted ? undefined : snapshotDirectoryIdentity(newMemory);
          if (state.rootExisted) {
            throw new Error('Project move target already has project Memory');
          }
          try {
            // Recheck the registry under the target lock; a failure here must
            // still clean up the empty root this lock created.
            if (readProjectBinding(runtime.stateRoot, proposal.newRoot)) {
              throw new Error('Project move target already has a binding');
            }
            writeValidated(newMemory, rebasedPaths, console, { rootKind: 'project' });
            const rebasedDigest = migrationSourceDigest(rebased);
            writeMoveJournal(runtime, { ...journal, rebasedDigest });
            hooks.beforeBindingPublish?.();
            atomicWrite(
              bindingPath(runtime.stateRoot, proposal.newRoot),
              `${JSON.stringify(newBinding, null, 2)}\n`,
              0o600,
            );
            hooks.afterBindingPublish?.();
            rmSync(bindingPath(runtime.stateRoot, proposal.oldRoot), { force: true });
            quarantineSourceAndComplete(
              runtime,
              journal,
              oldMemory,
              quarantinePath,
              rebasedDigest,
              hooks,
            );
          } catch (error) {
            const rollbackErrors = rollbackLegacyMove(
              runtime,
              journal,
              oldMemory,
              newMemory,
              rootIdentity,
              rebasedPaths,
              quarantinePath,
            );
            try {
              writeMoveJournal(runtime, { ...journal, status: 'failed' });
            } catch (journalError) {
              rollbackErrors.push(String(journalError));
            }
            if (rollbackErrors.length > 0) {
              throw new Error(
                `Project move failed and rollback was incomplete: ${String(error)}; unresolved: ${rollbackErrors.join('; ')}`,
                { cause: error instanceof Error ? error : undefined },
              );
            }
            throw error;
          }
        },
        [],
        { directoryMode: 0o700 },
      );
    });
  });
}
