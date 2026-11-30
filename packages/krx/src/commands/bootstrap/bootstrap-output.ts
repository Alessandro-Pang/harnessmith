import {
  type BootstrapMemoryRead,
  bootstrapMemoryCandidateRowLimit,
} from '../../lib/bootstrap/bootstrap-memory.js';
import type { BootstrapTaskRead } from '../../lib/bootstrap/bootstrap-tasks.js';
import {
  type ProjectSnapshotBudgetResult,
  statusRawByteLimit,
} from '../../lib/workspace/project-snapshot.js';
import { type BootstrapReport, measure, serializeBootstrapReport } from './bootstrap-report.js';

export type Reduction = (report: BootstrapReport) => void;

/** Stable brief degradation order: lowest-priority guidance fields drop first. */
export const briefReductions: Reduction[] = [
  (report) => {
    report.memoryRecommendations = report.memoryRecommendations.slice(0, 4);
  },
  (report) => {
    report.memoryRecommendations = [];
  },
  (report) => {
    report.taskSummaries = report.taskSummaries.slice(0, 2);
  },
  (report) => {
    report.taskSummaries = report.taskSummaries.slice(0, 1);
  },
  (report) => {
    report.taskSummaries = [];
  },
  (report) => {
    report.reasons = report.reasons.slice(0, 8);
  },
  (report) => {
    report.reasons = report.reasons.slice(0, 3);
  },
  (report) => {
    if (report.route) report.route.reasoningModes = [];
  },
  (report) => {
    if (report.route) report.route.omittedTopics = [];
  },
  (report) => {
    report.reasons = [
      'Output budget-exhausted: guidance fields were dropped to fit the brief output budget',
    ];
  },
];

export const fullReductions: Reduction[] = [
  (report) => {
    if (report.detail === 'full') report.memory.metadata = report.memory.metadata.slice(0, 32);
  },
  (report) => {
    report.memoryRecommendations = report.memoryRecommendations.slice(0, 8);
  },
  (report) => {
    report.taskSummaries = report.taskSummaries.slice(0, 8);
  },
  (report) => {
    if (report.detail === 'full') report.memory.metadata = [];
  },
  (report) => {
    report.memoryRecommendations = [];
  },
  (report) => {
    report.taskSummaries = [];
  },
  (report) => {
    report.reasons = report.reasons.slice(0, 8);
  },
];

/**
 * Guaranteed-minimal fail-closed skeleton. Every remaining string is bounded by
 * construction and all guidance arrays are emptied, then the report serializes
 * compactly (`scan.outputCompact`), so the final output fits any budget at or
 * above the minimal skeleton size. Long absolute paths can never push it over.
 */
const failClosedPathLimit = 48;
function boundPath(value: string): string {
  return value.length > failClosedPathLimit ? `${value.slice(0, failClosedPathLimit)}…` : value;
}

function reduceToFailClosed(report: BootstrapReport): void {
  report.scan.outputCompact = true;
  report.skill = boundPath(report.skill);
  report.projectSummary.root = boundPath(report.projectSummary.root);
  report.projectSummary.branch = null;
  report.projectSummary.head = null;
  report.projectSummary.workspaceDigest = null;
  report.memory.root = boundPath(report.memory.root);
  report.memoryRecommendations = [];
  report.taskSummaries = [];
  report.omitted.sections = [];
  report.reasons = ['Output budget-exhausted: fail-closed minimal report'];
  if (report.detail === 'full') {
    report.memory.metadata = [];
    report.memory.core = null;
    report.memory.maintenance = null;
  }
  if (report.route) {
    report.route.load = [];
    report.route.reasoningModes = [];
    report.route.omittedTopics = [];
    report.route.omittedRequiredTopics = [];
    report.route.primaryPlaybook = null;
    report.route.ask =
      'Output budget exhausted; route guidance unavailable. Stop and retry from a shorter workspace path.';
  }
}

/**
 * Enforce the output hard budget by dropping fields in a stable priority order.
 * A small margin is reserved so the finalize step's added reasons/digits still
 * fit. After the reductions and the final guidance guard, the serialization is
 * re-measured; if the skeleton itself still exceeds the budget (e.g. very long
 * absolute paths), a guaranteed-minimal fail-closed report is emitted instead.
 * Never emits an oversized JSON document.
 */
export function fitOutputBudget(
  report: BootstrapReport,
  maxBytes: number,
  maxLines: number,
  reductions: Reduction[],
): boolean {
  const byteTarget = maxBytes - 64;
  const lineTarget = maxLines - 2;
  let degraded = false;
  for (const reduce of reductions) {
    const { bytes, lines } = measure(serializeBootstrapReport(report));
    if (bytes <= byteTarget && lines <= lineTarget) return degraded;
    reduce(report);
    degraded = true;
  }
  let size = measure(serializeBootstrapReport(report));
  if (size.bytes > byteTarget || size.lines > lineTarget) {
    // Final guard: keep only the entry-essential skeleton.
    report.memoryRecommendations = [];
    report.taskSummaries = [];
    report.reasons = [
      'Output budget-exhausted: guidance fields were dropped to fit the output budget',
    ];
    if (report.route) {
      report.route.reasoningModes = [];
      report.route.omittedTopics = [];
    }
    degraded = true;
    size = measure(serializeBootstrapReport(report));
    if (size.bytes > byteTarget || size.lines > lineTarget) {
      reduceToFailClosed(report);
    }
  }
  return degraded;
}

/** Structured budget-exhaustion signals; never disguised as an empty result. */
export function collectBudgetExhaustion(
  snapshotResult: ProjectSnapshotBudgetResult,
  memory: BootstrapMemoryRead,
  tasks: BootstrapTaskRead,
  reasons: string[],
): string[] {
  const exhausted: string[] = [];
  if (memory.discoveredMetadata > bootstrapMemoryCandidateRowLimit)
    exhausted.push('memory-metadata');
  if (tasks.budgetExhausted) exhausted.push('task-ledger');
  if (snapshotResult.statusRawBytes > statusRawByteLimit || snapshotResult.statusRawTruncated) {
    exhausted.push('status-raw');
    reasons.push(
      snapshotResult.statusRawTruncated
        ? `Status raw input budget-exhausted: producer stopped at the ${statusRawByteLimit} byte limit`
        : `Status raw input budget-exhausted: ${snapshotResult.statusRawBytes} bytes, ${statusRawByteLimit} limit`,
    );
  }
  if (snapshotResult.workspace.status === 'budget-exhausted') {
    exhausted.push('workspace-digest');
    if (snapshotResult.workspace.reason) reasons.push(snapshotResult.workspace.reason);
  } else if (snapshotResult.workspace.status === 'unavailable' && snapshotResult.workspace.reason) {
    reasons.push(snapshotResult.workspace.reason);
  }
  return exhausted;
}

export interface BootstrapFinalizeOptions {
  /** Active ledgers identified by the Task read; never the discovered total. */
  activeTasks: number;
  discoveredRecommendations: number;
  preliminaryTruncated: boolean;
  degraded: boolean;
}

/**
 * Record the exact final serialized size. The digit fields participate in the
 * serialization, so iterate to a fixed point; the recorded bytes/lines then
 * equal the actual emitted JSON measured by `serializeBootstrapReport`.
 */
function recordOutputSize(report: BootstrapReport): void {
  for (let pass = 0; pass < 4; pass += 1) {
    const size = measure(serializeBootstrapReport(report));
    if (report.scan.outputBytes === size.bytes && report.scan.outputLines === size.lines) return;
    report.scan.outputBytes = size.bytes;
    report.scan.outputLines = size.lines;
  }
}

/** Recompute omitted/truncated after degradation and enforce the final hard budget. */
export function finalizeBootstrapReport(
  report: BootstrapReport,
  options: BootstrapFinalizeOptions,
): void {
  if (options.degraded) {
    report.scan.budgetExhausted.push('output');
    report.reasons.push('Output truncated: fields were dropped to fit the output budget');
  }
  report.omitted.activeTasks = Math.max(0, options.activeTasks - report.taskSummaries.length);
  report.omitted.recommendations = Math.max(
    0,
    options.discoveredRecommendations - report.memoryRecommendations.length,
  );
  report.truncated = options.preliminaryTruncated || options.degraded;
  recordOutputSize(report);
  // Final enforcement on the actual serialization: even the entry skeleton must
  // fit the hard budget; otherwise emit the guaranteed-minimal fail-closed report.
  const size = measure(serializeBootstrapReport(report));
  if (size.bytes > report.scan.maxOutputBytes || size.lines > report.scan.maxOutputLines) {
    reduceToFailClosed(report);
    report.truncated = true;
    if (!report.scan.budgetExhausted.includes('output')) report.scan.budgetExhausted.push('output');
    recordOutputSize(report);
  }
}
