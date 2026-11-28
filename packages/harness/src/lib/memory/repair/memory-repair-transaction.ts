import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { atomicWrite } from '@harnessmith/shared/filesystem/atomic-write';
import { assertSafePath } from '@harnessmith/shared/filesystem/path';
import type { Io, Runtime } from '../../../types.js';
import { calendarDate } from '../../filesystem/calendar-date.js';
import { withExclusiveDirectoryLock } from '../../filesystem/exclusive-lock.js';
import { withMemoryLock } from '../../filesystem/memory-lock.js';
import { memoryCoreBudget } from '../core/memory-core-budget.js';
import { readMemoryDocument } from '../core/memory-path.js';
import { validateMemoryRoot } from '../core/memory-validation.js';
import {
  assertExactFileState,
  type ExactFileState,
  restoreExactFileState,
} from '../core/memory-write.js';
import { memoryMaintenanceReport } from '../maintenance/memory-maintenance.js';
import {
  type ApplyOptions,
  compactCoreContent,
  digest,
  type MemoryRepairReport,
  type RepairProposal,
  revalidateProposal,
} from './memory-repair-contract.js';
import {
  cleanupRepairJournal,
  type RepairMarker,
  repairJournalPaths,
  repairMarkerPath,
  writeRepairMarker,
} from './memory-repair-journal.js';

export type { RepairJournalObservation } from './memory-repair-journal.js';
export { discoverRepairJournals } from './memory-repair-journal.js';
export { applyJournalRecovery } from './memory-repair-recovery.js';

function rollbackCore(
  root: string,
  path: string,
  before: ExactFileState,
  attempted: ExactFileState,
  error: unknown,
  marker: RepairMarker,
): never {
  const rollbackError = restoreExactFileState(root, path, before, attempted);
  if (rollbackError) {
    throw new Error(
      `Core repair failed and rollback was incomplete: ${String(error)}; ${rollbackError}; recovery marker ${repairMarkerPath(marker)}`,
      { cause: error instanceof Error ? error : undefined },
    );
  }
  cleanupRepairJournal(marker);
  throw error;
}

function coreMarker(
  runtime: Runtime,
  proposal: RepairProposal,
  root: string,
  path: string,
  backup: string,
  before: ExactFileState,
  attempted: ExactFileState,
): RepairMarker {
  return {
    version: 1,
    owner: runtime.owner,
    proposalId: proposal.proposalId,
    action: 'compact-core-index',
    stage: 'prepared',
    root,
    target: path,
    backup,
    beforeDigest: digest(before.content),
    afterDigest: digest(attempted.content),
    mode: before.mode,
    createdAt: new Date().toISOString(),
  };
}

export function applyCoreRepairTransaction(
  runtime: Runtime,
  proposal: RepairProposal,
  rootKind: 'global' | 'project',
  io: Io,
  options: ApplyOptions,
  diagnose: () => MemoryRepairReport,
  projectRoot: string | null = null,
): void {
  const path = proposal.affectedPaths[0];
  if (!path) throw new Error('Core repair requires an affected path');
  const root = dirname(path);
  const journal = repairJournalPaths(runtime, proposal.proposalId);
  withExclusiveDirectoryLock(journal.root, 'Repair journal', () =>
    withMemoryLock(
      root,
      () => {
        options.beforeRevalidate?.();
        revalidateProposal(proposal, diagnose);
        assertSafePath(root, path);
        const entry = lstatSync(path);
        const before = {
          exists: true,
          content: readFileSync(path, 'utf8'),
          mode: entry.mode & 0o777,
        } as const;
        const attempted = {
          exists: true,
          content: compactCoreContent(before.content),
          mode: before.mode,
        } as const;
        const marker = coreMarker(runtime, proposal, root, path, journal.backup, before, attempted);
        if (existsSync(journal.marker) || existsSync(journal.backup)) {
          throw new Error('Repair journal target already exists; diagnose before retrying');
        }
        assertExactFileState(path, before, 'Core repair');
        atomicWrite(journal.backup, before.content, 0o600);
        writeRepairMarker(journal.marker, marker);
        try {
          atomicWrite(path, attempted.content, attempted.mode);
          marker.stage = 'mutated';
          writeRepairMarker(journal.marker, marker);
          validateMemoryRoot(root, io, { quietSuccess: true, rootKind });
          options.beforeVerify?.();
          if (memoryCoreBudget(readMemoryDocument(path)).status !== 'ok') {
            throw new Error('Core repair verifier failed: budget remains over limit');
          }
          const maintenance = memoryMaintenanceReport(
            root,
            calendarDate(runtime),
            options.projectRelations,
            projectRoot,
          );
          if (maintenance.unindexed.length > 0) {
            throw new Error('Core repair verifier failed: active memory remains unindexed');
          }
          cleanupRepairJournal(marker);
        } catch (error) {
          rollbackCore(root, path, before, attempted, error, marker);
        }
      },
      [],
      { requireExisting: true },
    ),
  );
}
