import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Io, Runtime } from '../../../types.js';
import { calendarDate } from '../../filesystem/calendar-date.js';
import { validateMemoryRoot } from '../core/memory-validation.js';
import { withGlobalMemoryTransaction } from '../lifecycle/global-memory.js';
import {
  memoryMaintenanceReport,
  type ProjectRelationsReader,
} from '../maintenance/memory-maintenance.js';
import { type ApplyOptions, memorySources, repairContext } from './memory-repair-contract.js';
import { diagnoseMemoryRepair } from './memory-repair-plan.js';
import {
  applyCoreRepairTransaction,
  applyJournalRecovery,
  discoverRepairJournals,
} from './memory-repair-transaction.js';

function verifyIndexedMemory(
  runtime: Runtime,
  root: string,
  rootKind: 'global' | 'project',
  io: Io,
  projectRelations?: ProjectRelationsReader,
  projectRoot?: string | null,
): void {
  validateMemoryRoot(root, io, { quietSuccess: true, rootKind });
  const maintenance = memoryMaintenanceReport(
    root,
    calendarDate(runtime),
    projectRelations,
    projectRoot ?? null,
  );
  if (maintenance.unindexed.length > 0) {
    throw new Error(`Repair verifier found ${maintenance.unindexed.length} unindexed memories`);
  }
}

import { loadCurrentIndex, refreshSearchIndex } from '../../search/search-index-store.js';

export function applyMemoryRepair(
  runtime: Runtime,
  scope: string,
  proposalId: string,
  io: Io = console,
  options: ApplyOptions = {},
) {
  assertRuntimeCanMutate(runtime);
  const report = diagnoseMemoryRepair(runtime, scope, io);
  const selected = report.proposals.find((candidate) => candidate.proposalId === proposalId);
  if (!selected) throw new Error('Repair proposal changed or is no longer applicable');
  const { rootKind, projectRoot } = repairContext(runtime, scope);
  if (selected.action === 'initialize-missing-memory') {
    const verify = () => {
      options.beforeVerify?.();
      verifyIndexedMemory(
        runtime,
        report.root,
        rootKind,
        io,
        options.projectRelations,
        projectRoot,
      );
    };
    if (rootKind === 'global') withGlobalMemoryTransaction(runtime, verify);
    else {
      const withProjectTransaction = options.withProjectTransaction;
      if (!withProjectTransaction) {
        throw new Error('Project memory repair requires an injected project transaction runner');
      }
      withProjectTransaction(runtime, scope, verify);
    }
  } else if (selected.action === 'rebuild-derived-index') {
    const sources = memorySources(report.root);
    refreshSearchIndex(runtime, sources, {});
    options.beforeVerify?.();
    loadCurrentIndex(runtime, sources, {});
  } else if (selected.action === 'compact-core-index') {
    applyCoreRepairTransaction(
      runtime,
      selected,
      rootKind,
      io,
      options,
      () => diagnoseMemoryRepair(runtime, scope, io),
      projectRoot,
    );
  } else {
    const markerPath = selected.affectedPaths.find((path) => path.endsWith('.json'));
    const journal = discoverRepairJournals(runtime, report.root).find(
      ({ marker }) => marker === markerPath,
    );
    if (!journal) throw new Error('Repair recovery proposal changed');
    applyJournalRecovery(runtime, journal, selected, rootKind, io, options, () =>
      diagnoseMemoryRepair(runtime, scope, io),
    );
  }
  return {
    version: 1 as const,
    mode: 'applied' as const,
    proposalId,
    action: selected.action,
    affectedPaths: selected.affectedPaths,
    verification: { status: 'passed' as const, command: selected.verifier.command, exitCode: 0 },
    recovery: selected.backup,
  };
}
