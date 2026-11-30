import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { canonicalPath, isPathInside } from '@kyrbis/shared/filesystem/path';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Runtime } from '../../types.js';
import { calendarDate } from '../filesystem/calendar-date.js';
import { withMemoryLock } from '../filesystem/locking/memory-lock.js';
import { centralProjectTaskRoot } from '../memory/project/central-store.js';
import { resolveProjectMemoryContext } from '../memory/project/project-memory-context.js';
import { readProjectBinding } from '../memory/project/project-registry-files.js';
import { memoryTreeDigest, memoryTreeEntries } from './memory-entries.js';
import { applyCentralMove, recoverCentralMove } from './project-move-central.js';
import {
  assertMoveJournalIdentity,
  findPendingMoveJournal,
  type MoveJournal,
  moveProposalDigest,
  readMoveJournal,
  sameJsonValue,
} from './project-move-journal.js';

export interface ProjectMoveProposal {
  schemaVersion: 2;
  action: 'move-project';
  proposalId: string;
  oldRoot: string;
  newRoot: string;
  /** Central Memory root bound at plan time; recovery must verify it again. */
  targetMemoryRoot: string;
  /** Independent Task store whose ledgers are rebased by the move. */
  targetTaskRoot: string;
  storeId: string;
  sourceDigest: string;
  expiresOn: string;
}

export interface MoveHooks {
  beforeRebase?: () => void;
  beforeBindingPublish?: () => void;
  afterBindingPublish?: () => void;
}

function plan(runtime: Runtime, oldRoot: string, newRoot: string): ProjectMoveProposal {
  const context = resolveProjectMemoryContext(runtime, oldRoot);
  if (
    context.resolution !== 'bound' ||
    !context.binding ||
    !context.storeId ||
    !context.projectId
  ) {
    throw new Error('Project move requires a bound central project Memory context');
  }
  const targetMemory = context.memoryRoot;
  const targetTask = centralProjectTaskRoot(runtime, context.projectId);
  if (
    isPathInside(targetMemory, newRoot) ||
    isPathInside(newRoot, targetMemory) ||
    isPathInside(targetTask, newRoot) ||
    isPathInside(newRoot, targetTask)
  ) {
    throw new Error('Project move target must not overlap the central Memory root');
  }
  if (!existsSync(newRoot) || existsSync(join(newRoot, '.agent-docs'))) {
    throw new Error('Project move target must be an existing directory without project Memory');
  }
  if (readProjectBinding(runtime.stateRoot, newRoot)) {
    throw new Error('Project move target already has a binding');
  }
  // Schema 2 Memory records are keyed by the stable projectId; only the
  // independent Task store carries checkout identity that a move rebases.
  const taskEntries = existsSync(targetTask) ? memoryTreeEntries(targetTask) : [];
  const proposal = {
    schemaVersion: 2 as const,
    action: 'move-project' as const,
    oldRoot,
    newRoot,
    targetMemoryRoot: targetMemory,
    targetTaskRoot: targetTask,
    storeId: context.storeId,
    sourceDigest: memoryTreeDigest(taskEntries),
    expiresOn: calendarDate(runtime),
  };
  return { ...proposal, proposalId: moveProposalDigest(proposal) };
}

export function planProjectMove(runtime: Runtime, oldRoot: string, newRoot: string) {
  oldRoot = canonicalPath(oldRoot);
  newRoot = canonicalPath(newRoot);
  const pending = findPendingMoveJournal(runtime, oldRoot, newRoot);
  if (pending) {
    assertMoveJournalIdentity(pending, pending.proposalId);
    return pending.proposal;
  }
  return plan(runtime, oldRoot, newRoot);
}

function completeMoveResult(
  runtime: Runtime,
  oldRoot: string,
  newRoot: string,
  journal: MoveJournal,
) {
  const current = readProjectBinding(runtime.stateRoot, newRoot);
  if (
    readProjectBinding(runtime.stateRoot, oldRoot) ||
    !current ||
    !sameJsonValue(current, journal.newBinding)
  ) {
    throw new Error('Move journal is complete but the bindings do not match it');
  }
  return { ...journal.proposal, action: 'moved' as const };
}

export function applyProjectMove(
  runtime: Runtime,
  oldRoot: string,
  newRoot: string,
  expectedProposalId: string,
  hooks: MoveHooks = {},
) {
  assertRuntimeCanMutate(runtime);
  oldRoot = canonicalPath(oldRoot);
  newRoot = canonicalPath(newRoot);
  const journal = readMoveJournal(runtime, expectedProposalId);
  if (journal) {
    assertMoveJournalIdentity(journal, expectedProposalId);
    if (journal.proposal.oldRoot !== oldRoot || journal.proposal.newRoot !== newRoot) {
      throw new Error('Move journal does not match the requested checkout roots');
    }
    if (journal.status === 'complete') {
      return completeMoveResult(runtime, oldRoot, newRoot, journal);
    }
    if (journal.status === 'pending') {
      mkdirSync(newRoot, { recursive: true });
      return withMemoryLock(oldRoot, () =>
        withMemoryLock(newRoot, () => recoverCentralMove(runtime, journal)),
      );
    }
  }
  const binding = readProjectBinding(runtime.stateRoot, oldRoot);
  if (!binding) throw new Error('Project move requires an existing binding');
  mkdirSync(newRoot, { recursive: true });
  let applied: ProjectMoveProposal | undefined;
  withMemoryLock(oldRoot, () =>
    withMemoryLock(newRoot, () => {
      const proposal = plan(runtime, oldRoot, newRoot);
      if (proposal.proposalId !== expectedProposalId) {
        throw new Error('Project move proposal is stale or source content changed');
      }
      applied = proposal;
      applyCentralMove(runtime, proposal, binding, hooks);
    }),
  );
  return { ...(applied as ProjectMoveProposal), action: 'moved' as const };
}
