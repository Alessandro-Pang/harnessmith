import { calendarDate } from '../../lib/filesystem/calendar-date.js';
import {
  type MemoryMaintenanceReport,
  memoryMaintenanceReport,
} from '../../lib/memory/maintenance/memory-maintenance.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import { workflowRelationsForScope } from '../../lib/workflow/workflow-relations.js';
import type { Io, Runtime } from '../../types.js';

/**
 * Public schema 2 maintenance: a bounded, report-only read of the managed store.
 * Legacy Markdown roots fail closed inside the storage owner; nothing is scanned
 * or migrated here.
 */
function renderReport(report: MemoryMaintenanceReport, io: Io): void {
  io.log(`Memory maintenance: ${report.root}`);
  io.log(`Result: ${report.summary.result}`);
  io.log(`Typed candidates: ${report.summary.totalCandidates}`);
  for (const item of report.candidates) {
    io.log(
      `  ${item.category}/${item.outcome} ${item.reasonCode} -> ${item.suggestedAction} (${item.risk}): ${item.evidence.join(', ')}`,
    );
  }
  io.log(`Unindexed active memory: ${report.unindexed.length}`);
  io.log(`Expired working memory: ${report.expiredWorking.length}`);
  io.log(`Closed archive candidates: ${report.closed.length}`);
  io.log(`Supersession cycles: ${report.supersessionCycles.length}`);
  io.log(`Duplicate active titles: ${report.duplicateTitles.length}`);
  io.log(`Active inputs: ${report.activeInputCount}`);
  io.log(`Workflow relation conflicts: ${report.relations.summary.conflicts}`);
}

export function memoryMaintenance(
  runtime: Runtime,
  input?: string,
  {
    json = false,
    global: globalFlag,
    project,
  }: { json?: boolean; global?: boolean; project?: string } = {},
  io: Io = console,
): MemoryMaintenanceReport {
  assertNoHighConfidenceSecret([input], 'Memory maintenance request');
  const report = memoryMaintenanceReport(runtime, input, {
    today: calendarDate(runtime),
    readRelations: workflowRelationsForScope,
    scopeOptions: {
      ...(globalFlag === undefined ? {} : { global: globalFlag }),
      ...(project === undefined ? {} : { project }),
    },
  });
  if (json) io.log(JSON.stringify(report, null, 2));
  else renderReport(report, io);
  return report;
}
