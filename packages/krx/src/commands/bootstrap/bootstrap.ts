import { basename, join } from 'node:path';
import {
  bootstrapBriefRecommendationLimit,
  bootstrapMetadataLimit,
  bootstrapRecommendationLimit,
  readBootstrapMemory,
  recommendedBootstrapReads,
} from '../../lib/bootstrap/bootstrap-memory.js';
import {
  bootstrapBriefTaskLedgerLimit,
  bootstrapFullTaskLedgerLimit,
  readBootstrapTasks,
} from '../../lib/bootstrap/bootstrap-tasks.js';
import { projectMemorySnapshot } from '../../lib/memory/project/project-memory-snapshot.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import { projectSnapshotWithBudget } from '../../lib/workspace/project-snapshot.js';
import type { Io, Runtime } from '../../types.js';
import {
  briefReductions,
  collectBudgetExhaustion,
  finalizeBootstrapReport,
  fitOutputBudget,
  fullReductions,
} from './bootstrap-output.js';
import {
  assembleBootstrapReport,
  type BootstrapBriefReport,
  type BootstrapFullReport,
  type BootstrapOptions,
  type BootstrapReport,
  serializeBootstrapReport,
} from './bootstrap-report.js';
import { bootstrapRoute } from './bootstrap-route.js';

export { briefReductions, fitOutputBudget } from './bootstrap-output.js';
export {
  type BootstrapBriefReport,
  type BootstrapFullReport,
  type BootstrapOptions,
  type BootstrapReport,
  bootstrapBriefOutputByteLimit,
  bootstrapBriefOutputLineLimit,
} from './bootstrap-report.js';

function outputBootstrap(report: BootstrapReport, json: boolean, io: Io): void {
  if (json) {
    io.log(serializeBootstrapReport(report));
    return;
  }
  io.log(`Bootstrap: ${report.projectSummary.root}`);
  io.log(`Detail: ${report.detail}`);
  io.log(`Memory: ${report.memory.state}`);
  io.log(`Active tasks: ${report.taskSummaries.length}`);
  io.log(`Recommended reads: ${report.memoryRecommendations.length}`);
  if (report.truncated) io.log('Bootstrap result is truncated');
  if (report.route) {
    io.log(
      `Route: ${report.route.status}${report.route.primaryPlaybook ? ` ${basename(report.route.primaryPlaybook, '.md')}` : ''}`,
    );
    for (const path of report.route.load) io.log(`Load: ${path}`);
    if (report.route.ask) io.log(`Ask: ${report.route.ask}`);
  }
}

export function bootstrapProject(
  runtime: Runtime,
  project: string,
  options: BootstrapOptions & { detail: 'full' },
  io?: Io,
): BootstrapFullReport;
export function bootstrapProject(
  runtime: Runtime,
  project: string,
  options?: BootstrapOptions & { detail?: 'brief' },
  io?: Io,
): BootstrapBriefReport;
export function bootstrapProject(
  runtime: Runtime,
  project: string,
  options: BootstrapOptions,
  io?: Io,
): BootstrapReport;
export function bootstrapProject(
  runtime: Runtime,
  project: string,
  {
    detail = 'brief',
    json = false,
    query = [],
    intent,
    continueFrom,
    relevance,
  }: BootstrapOptions = {},
  io: Io = console,
): BootstrapReport {
  assertNoHighConfidenceSecret([project], 'Bootstrap request');
  const route =
    query.length > 0
      ? bootstrapRoute(runtime, query, intent, {
          ...(continueFrom === undefined ? {} : { continueFrom }),
        })
      : null;
  const snapshotResult = projectSnapshotWithBudget(project, {
    runtime,
    memorySnapshot: projectMemorySnapshot,
  });
  const reasons: string[] = [];
  const memory = readBootstrapMemory(runtime, snapshotResult.snapshot, reasons, relevance);
  const ledgerLimit =
    detail === 'brief' ? bootstrapBriefTaskLedgerLimit : bootstrapFullTaskLedgerLimit;
  const tasks = readBootstrapTasks(runtime, snapshotResult.snapshot, reasons, ledgerLimit);
  const recommendationLimit =
    detail === 'brief' ? bootstrapBriefRecommendationLimit : bootstrapRecommendationLimit;
  const recommendationRead = recommendedBootstrapReads(
    snapshotResult.snapshot.memory.root,
    memory,
    reasons,
    recommendationLimit,
  );
  const budgetExhausted = collectBudgetExhaustion(snapshotResult, memory, tasks, reasons);
  const report = assembleBootstrapReport({
    detail,
    skill: join(runtime.harnessRoot, 'SKILL.md'),
    route,
    snapshotResult,
    memory,
    tasks,
    recommendations: recommendationRead.recommendations,
    discoveredRecommendations: recommendationRead.discovered,
    reasons,
    budgetExhausted,
    ledgerLimit,
    recommendationLimit,
  });
  const preliminaryTruncated =
    report.omitted.activeTasks > 0 ||
    report.omitted.recommendations > 0 ||
    memory.discoveredMetadata > bootstrapMetadataLimit ||
    budgetExhausted.length > 0;
  const degraded = fitOutputBudget(
    report,
    report.scan.maxOutputBytes,
    report.scan.maxOutputLines,
    detail === 'brief' ? briefReductions : fullReductions,
  );
  finalizeBootstrapReport(report, {
    activeTasks: tasks.active,
    discoveredRecommendations: recommendationRead.discovered,
    preliminaryTruncated,
    degraded,
  });
  outputBootstrap(report, json, io);
  return report;
}
