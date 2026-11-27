import { existsSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Runtime } from '../../types.js';
import { atomicWrite } from '../filesystem/files.js';
import { withMemoryLock } from '../memory/memory-lock.js';
import { writeValidated } from '../memory/memory-write.js';
import { bindingPath, readProjectBinding } from '../memory/project-registry-files.js';
import {
  migrationEntries,
  migrationEntryPath,
  migrationSourceDigest,
} from './migration-entries.js';
import { type MoveJournal, sameJsonValue, writeMoveJournal } from './project-move-journal.js';
import {
  entryPaths,
  quarantinePathFor,
  quarantineSourceAndComplete,
} from './project-move-legacy.js';
import { rebasedEntries } from './project-move-rebase.js';

function treeDigest(memoryRoot: string): string {
  return migrationSourceDigest(migrationEntries(memoryRoot));
}

function publishAndQuarantine(
  runtime: Runtime,
  journal: MoveJournal,
  oldMemory: string,
  quarantinePath: string,
  rebasedDigest: string,
) {
  atomicWrite(
    bindingPath(runtime.stateRoot, journal.proposal.newRoot),
    `${JSON.stringify(journal.newBinding, null, 2)}\n`,
    0o600,
  );
  rmSync(bindingPath(runtime.stateRoot, journal.proposal.oldRoot), { force: true });
  quarantineSourceAndComplete(runtime, journal, oldMemory, quarantinePath, rebasedDigest, {});
  return { ...journal.proposal, action: 'moved' as const };
}

/** Dual bindings with newBinding == journal.newBinding is a legitimate mid-publish state. */
function recoverPublishedTarget(
  runtime: Runtime,
  journal: MoveJournal,
  oldMemory: string,
  newMemory: string,
  quarantinePath: string,
) {
  const rebasedDigest = journal.rebasedDigest;
  if (!rebasedDigest || !existsSync(newMemory) || treeDigest(newMemory) !== rebasedDigest) {
    throw new Error('Move target drifted after binding publication; recovery is a conflict');
  }
  return withMemoryLock(
    newMemory,
    () => {
      if (treeDigest(newMemory) !== rebasedDigest) {
        throw new Error('Move target drifted after binding publication; recovery is a conflict');
      }
      rmSync(bindingPath(runtime.stateRoot, journal.proposal.oldRoot), { force: true });
      quarantineSourceAndComplete(runtime, journal, oldMemory, quarantinePath, rebasedDigest, {});
      return { ...journal.proposal, action: 'moved' as const };
    },
    [],
    { directoryMode: 0o700 },
  );
}

/** The target is the exact recorded rebased state; complete without rewriting it. */
function completeExactTarget(
  runtime: Runtime,
  journal: MoveJournal,
  oldMemory: string,
  newMemory: string,
  quarantinePath: string,
  rebasedDigest: string,
) {
  return withMemoryLock(
    newMemory,
    () => {
      if (readProjectBinding(runtime.stateRoot, journal.proposal.newRoot)) {
        throw new Error('Project move target already has a binding');
      }
      if (treeDigest(newMemory) !== rebasedDigest) {
        throw new Error('Move target was overwritten after the crash; refusing to replace it');
      }
      return publishAndQuarantine(runtime, journal, oldMemory, quarantinePath, rebasedDigest);
    },
    [],
    { directoryMode: 0o700 },
  );
}

/** Only for a partial target whose rebased digest was never recorded. */
function rewritePartialTarget(
  runtime: Runtime,
  journal: MoveJournal,
  oldMemory: string,
  newMemory: string,
  quarantinePath: string,
) {
  const proposal = journal.proposal;
  const rebased = rebasedEntries(oldMemory, proposal.oldRoot, proposal.newRoot, false);
  const rebasedPaths = entryPaths(newMemory, rebased);
  const claimed = new Set(rebasedPaths.map((entry) => entry.path));
  if (
    existsSync(newMemory) &&
    !migrationEntries(newMemory).every((entry) =>
      claimed.has(migrationEntryPath(newMemory, entry.path)),
    )
  ) {
    throw new Error('Move target contains unknown content; refusing to overwrite it');
  }
  return withMemoryLock(
    newMemory,
    () => {
      if (readProjectBinding(runtime.stateRoot, proposal.newRoot)) {
        throw new Error('Project move target already has a binding');
      }
      writeValidated(newMemory, rebasedPaths, console, { rootKind: 'project' });
      const rebasedDigest = migrationSourceDigest(rebased);
      writeMoveJournal(runtime, { ...journal, rebasedDigest });
      return publishAndQuarantine(runtime, journal, oldMemory, quarantinePath, rebasedDigest);
    },
    [],
    { directoryMode: 0o700 },
  );
}

/**
 * Forward recovery after a hard exit; caller holds the old/new checkout locks.
 * Every destructive step requires a digest proof: a rebuilt source, a drifted
 * target, or a tampered quarantine is a conflict that preserves all content.
 */
export function recoverLegacyMove(runtime: Runtime, journal: MoveJournal) {
  const proposal = journal.proposal;
  const oldMemory = join(proposal.oldRoot, '.agent-docs');
  const newMemory = join(proposal.newRoot, '.agent-docs');
  const quarantinePath = journal.quarantinePath ?? quarantinePathFor(proposal);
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
  if (newBinding && !oldBinding) {
    if (existsSync(oldMemory)) {
      return withMemoryLock(oldMemory, () => {
        if (treeDigest(oldMemory) !== journal.sourceDigest) {
          throw new Error(
            'Move source was rebuilt after the crash; refusing to quarantine the new source',
          );
        }
        quarantineSourceAndComplete(
          runtime,
          journal,
          oldMemory,
          quarantinePath,
          journal.rebasedDigest ?? journal.sourceDigest,
          {},
        );
        return { ...proposal, action: 'moved' as const };
      });
    }
    if (existsSync(quarantinePath) && treeDigest(quarantinePath) === journal.sourceDigest) {
      rmSync(quarantinePath, { recursive: true, force: true });
    }
    writeMoveJournal(runtime, { ...journal, status: 'complete' });
    return { ...proposal, action: 'moved' as const };
  }
  if (!existsSync(oldMemory)) {
    if (!existsSync(quarantinePath) || treeDigest(quarantinePath) !== journal.sourceDigest) {
      throw new Error('Source Memory is missing; cannot recover the move');
    }
    renameSync(quarantinePath, oldMemory);
  }
  return withMemoryLock(oldMemory, () => {
    if (treeDigest(oldMemory) !== journal.sourceDigest) {
      throw new Error('Move source changed after the crash; refusing to rebase drifted source');
    }
    if (newBinding) {
      return recoverPublishedTarget(runtime, journal, oldMemory, newMemory, quarantinePath);
    }
    if (existsSync(newMemory) && journal.rebasedDigest) {
      if (treeDigest(newMemory) !== journal.rebasedDigest) {
        throw new Error('Move target was overwritten after the crash; refusing to replace it');
      }
      return completeExactTarget(
        runtime,
        journal,
        oldMemory,
        newMemory,
        quarantinePath,
        journal.rebasedDigest,
      );
    }
    return rewritePartialTarget(runtime, journal, oldMemory, newMemory, quarantinePath);
  });
}
