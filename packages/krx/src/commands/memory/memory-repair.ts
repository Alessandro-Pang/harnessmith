import {
  listStorageOperationsForScope,
  type StorageOperationSummary,
  type StorageRepairPlan,
  storageRepairPlan,
} from '../../lib/memory/storage/recovery/storage-repair-plan.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import type { Io, Runtime } from '../../types.js';

export interface MemoryRecoverListReport {
  version: 1;
  mode: 'report-only';
  root: string;
  operations: StorageOperationSummary[];
  pending: StorageOperationSummary[];
}

interface ScopeOptions {
  json?: boolean;
  global?: boolean;
  project?: string;
}

function scopeFlags({ global: globalFlag, project }: ScopeOptions) {
  return {
    ...(globalFlag === undefined ? {} : { global: globalFlag }),
    ...(project === undefined ? {} : { project }),
  };
}

/**
 * Read-only repair plan: precise, reversible candidates for missing bodies,
 * digest drift and pending operations. It never applies anything and never
 * recreates a missing body; applying stays behind `memory recover --operation`.
 */
export function memoryRepairPlan(
  runtime: Runtime,
  input?: string,
  io: Io = console,
  { json = false, ...flags }: ScopeOptions = {},
): StorageRepairPlan {
  assertNoHighConfidenceSecret([input], 'Memory repair plan request');
  const plan = storageRepairPlan(runtime, input, scopeFlags(flags));
  if (json) io.log(JSON.stringify(plan, null, 2));
  else {
    io.log(`Memory repair plan (report-only): ${plan.root}`);
    io.log(`Result: ${plan.summary.result} (${plan.summary.totalCandidates} candidate(s))`);
    for (const candidate of plan.candidates) {
      io.log(
        `  ${candidate.reasonCode} [${candidate.risk}] -> ${candidate.suggestedAction}: ${candidate.evidence.join(', ')}`,
      );
    }
  }
  return plan;
}

/** Read-only discoverable list of recorded storage operations for `memory recover`. */
export function memoryRecoverList(
  runtime: Runtime,
  input?: string,
  io: Io = console,
  { json = false, ...flags }: ScopeOptions = {},
): MemoryRecoverListReport {
  assertNoHighConfidenceSecret([input], 'Memory recover list request');
  const scene = listStorageOperationsForScope(runtime, input, scopeFlags(flags));
  const report: MemoryRecoverListReport = {
    version: 1,
    mode: 'report-only',
    root: scene.root,
    operations: scene.operations,
    pending: scene.pending,
  };
  if (json) io.log(JSON.stringify(report, null, 2));
  else {
    io.log(`Memory recover list (report-only): ${report.root}`);
    for (const operation of report.operations) {
      io.log(
        `  ${operation.operationId} ${operation.phase} ${operation.memoryId} -> krx memory recover ${input ?? '.'} --operation ${operation.operationId}`,
      );
    }
    if (report.operations.length === 0) io.log('  no recorded storage operations');
  }
  return report;
}
