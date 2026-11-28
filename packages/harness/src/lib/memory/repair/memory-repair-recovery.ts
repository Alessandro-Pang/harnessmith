import { lstatSync, readFileSync } from 'node:fs';
import { atomicWrite } from '@harnessmith/shared/filesystem/atomic-write';
import type { Io, Runtime } from '../../../types.js';
import { withExclusiveDirectoryLock } from '../../filesystem/exclusive-lock.js';
import { withMemoryLock } from '../../filesystem/memory-lock.js';
import { validateMemoryRoot } from '../core/memory-validation.js';
import { type ExactFileState, restoreExactFileState } from '../core/memory-write.js';
import {
  type ApplyOptions,
  digest,
  type MemoryRepairReport,
  type RepairProposal,
  revalidateProposal,
} from './memory-repair-contract.js';
import {
  cleanupRepairJournal,
  discoverRepairJournals,
  type RepairJournalObservation,
  type RepairMarker,
  repairJournalPaths,
} from './memory-repair-journal.js';

function recoveryFileStates(marker: RepairMarker, expectedTargetDigest: string) {
  const targetEntry = lstatSync(marker.target);
  const backupEntry = lstatSync(marker.backup);
  if (
    !targetEntry.isFile() ||
    targetEntry.isSymbolicLink() ||
    !backupEntry.isFile() ||
    backupEntry.isSymbolicLink()
  ) {
    throw new Error('Interrupted repair files changed; recovery is inconclusive');
  }
  const before = {
    exists: true,
    content: readFileSync(marker.target, 'utf8'),
    mode: targetEntry.mode & 0o777,
  } as const;
  const restored = {
    exists: true,
    content: readFileSync(marker.backup, 'utf8'),
    mode: marker.mode,
  } as const;
  if (before.mode !== marker.mode || digest(before.content) !== expectedTargetDigest) {
    throw new Error('Interrupted repair target changed; recovery is inconclusive');
  }
  if (digest(restored.content) !== marker.beforeDigest) {
    throw new Error('Interrupted repair backup changed; recovery is inconclusive');
  }
  return { before, restored };
}

function restoreInterrupted(
  marker: RepairMarker,
  rootKind: 'global' | 'project',
  io: Io,
  states: { before: ExactFileState; restored: ExactFileState },
): void {
  const { before, restored } = states;
  try {
    atomicWrite(marker.target, restored.content, restored.mode);
    validateMemoryRoot(marker.root, io, { quietSuccess: true, rootKind });
    cleanupRepairJournal(marker);
  } catch (error) {
    const rollbackError = restoreExactFileState(marker.root, marker.target, before, restored);
    if (rollbackError) {
      throw new Error(
        `Repair recovery failed and rollback was incomplete: ${String(error)}; ${rollbackError}`,
      );
    }
    throw error;
  }
}

export function applyJournalRecovery(
  runtime: Runtime,
  observation: RepairJournalObservation,
  proposal: RepairProposal,
  rootKind: 'global' | 'project',
  io: Io,
  options: ApplyOptions,
  diagnose: () => MemoryRepairReport,
): void {
  const marker = observation.markerRecord;
  if (!marker) throw new Error('Repair journal identity is not verified');
  const journal = repairJournalPaths(runtime, marker.proposalId);
  withExclusiveDirectoryLock(journal.root, 'Repair journal', () => {
    withMemoryLock(
      marker.root,
      () => {
        options.beforeRevalidate?.();
        revalidateProposal(proposal, diagnose);
        const current = discoverRepairJournals(runtime, marker.root).find(
          ({ marker: path }) => path === observation.marker,
        );
        if (
          !current ||
          current.status !== observation.status ||
          current.reasonCode !== observation.reasonCode ||
          JSON.stringify(current.markerRecord) !== JSON.stringify(observation.markerRecord)
        ) {
          throw new Error('Repair recovery proposal changed');
        }
        const currentMarker = current.markerRecord;
        if (!currentMarker) throw new Error('Repair journal identity is not verified');
        const states = recoveryFileStates(
          currentMarker,
          current.status === 'orphan-prepared'
            ? currentMarker.beforeDigest
            : currentMarker.afterDigest,
        );
        if (current.status === 'orphan-prepared') cleanupRepairJournal(currentMarker);
        else restoreInterrupted(currentMarker, rootKind, io, states);
      },
      [],
      { requireExisting: true },
    );
  });
}
