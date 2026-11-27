import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Runtime } from '../../types.js';
import { calendarDate } from '../filesystem/calendar-date.js';
import { canonicalPath, isPathInside, sameCanonicalPath } from '../filesystem/safe-path.js';
import { withMemoryLock } from '../memory/memory-lock.js';
import { ensureProjectBinding } from '../memory/project-binding.js';
import { resolveProjectMemoryContext } from '../memory/project-memory-context.js';
import { type ProjectBinding, readProjectBinding } from '../memory/project-registry-files.js';
import { readProjectRemoteUrls } from '../memory/project-remotes.js';
import { migrationEntries, migrationSourceDigest } from './migration-entries.js';
import { applyCentralMove, recoverCentralMove } from './project-move-central.js';
import {
  assertMoveJournalIdentity,
  findPendingMoveJournal,
  type MoveJournal,
  moveProposalDigest,
  readMoveJournal,
  sameJsonValue,
} from './project-move-journal.js';
import { applyLegacyMove } from './project-move-legacy.js';
import { recoverLegacyMove } from './project-move-legacy-recovery.js';

export interface ProjectMoveProposal {
  schemaVersion: 1;
  action: 'move-project';
  proposalId: string;
  oldRoot: string;
  newRoot: string;
  layout: 'legacy-project' | 'central-project';
  sourceDigest: string;
  expiresOn: string;
}

export interface MoveHooks {
  beforeRebase?: () => void;
  beforeBindingPublish?: () => void;
  afterBindingPublish?: () => void;
  afterSourceQuarantine?: () => void;
}

function plan(runtime: Runtime, oldRoot: string, newRoot: string): ProjectMoveProposal {
  const context = resolveProjectMemoryContext(runtime, oldRoot);
  if (context.resolution === 'conflict' || context.rootKind === 'global-personal') {
    throw new Error('Project move requires a valid project Memory context');
  }
  const targetMemory = join(newRoot, '.agent-docs');
  if (
    context.rootKind === 'legacy-project' &&
    (sameCanonicalPath(context.memoryRoot, targetMemory) ||
      isPathInside(context.memoryRoot, targetMemory) ||
      isPathInside(targetMemory, context.memoryRoot))
  ) {
    throw new Error('Project move target must not be inside the source Memory root');
  }
  if (!existsSync(newRoot) || existsSync(join(newRoot, '.agent-docs'))) {
    throw new Error('Project move target must be an existing directory without project Memory');
  }
  if (readProjectBinding(runtime.stateRoot, newRoot)) {
    throw new Error('Project move target already has a binding');
  }
  const proposal = {
    schemaVersion: 1 as const,
    action: 'move-project' as const,
    oldRoot,
    newRoot,
    layout: context.rootKind,
    sourceDigest: migrationSourceDigest(migrationEntries(context.memoryRoot)),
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
  ensureProjectBinding({
    stateRoot: runtime.stateRoot,
    projectRoot: oldRoot,
    remoteUrls: readProjectRemoteUrls(oldRoot),
  });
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
        withMemoryLock(newRoot, () =>
          journal.proposal.layout === 'central-project'
            ? recoverCentralMove(runtime, journal)
            : recoverLegacyMove(runtime, journal),
        ),
      );
    }
  }
  const binding: ProjectBinding | undefined = readProjectBinding(runtime.stateRoot, oldRoot);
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
      if (proposal.layout === 'central-project') {
        applyCentralMove(runtime, proposal, binding, hooks);
      } else {
        applyLegacyMove(runtime, proposal, binding, hooks);
      }
    }),
  );
  return { ...(applied as ProjectMoveProposal), action: 'moved' as const };
}
