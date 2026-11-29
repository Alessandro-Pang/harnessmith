import type { WorkflowRelationReport } from '../../lib/contract/workflow-relations.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import { workflowRelationsForScope } from '../../lib/workflow/workflow-relations.js';
import type { Io, Runtime } from '../../types.js';

function render(report: WorkflowRelationReport, io: Io): void {
  io.log(
    `Workflow relationships: ${report.summary.tasks} task(s), ${report.summary.memory} memory document(s)`,
  );
  io.log(`Conflicts: ${report.summary.conflicts}`);
  for (const conflict of report.conflicts) {
    io.log(`  ${conflict.code}: ${conflict.reference} (${conflict.evidence.join(', ')})`);
  }
}

export function workflowRelations(
  runtime: Runtime,
  project: string,
  { json = false }: { json?: boolean } = {},
  io: Io = console,
): WorkflowRelationReport {
  assertNoHighConfidenceSecret([project], 'Workflow relation request');
  const report = workflowRelationsForScope(runtime, project);
  if (json) io.log(JSON.stringify(report, null, 2));
  else render(report, io);
  return report;
}
