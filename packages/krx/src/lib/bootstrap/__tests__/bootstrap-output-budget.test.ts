import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  briefReductions,
  collectBudgetExhaustion,
  finalizeBootstrapReport,
  fitOutputBudget,
  fullReductions,
} from '../../../commands/bootstrap/bootstrap-output.js';
import {
  assembleBootstrapReport,
  type BootstrapReport,
  measure,
  serializeBootstrapReport,
} from '../../../commands/bootstrap/bootstrap-report.js';
import type { ProjectSnapshot } from '../../../types.js';
import {
  type ProjectSnapshotBudgetResult,
  statusRawByteLimit,
} from '../../workspace/project-snapshot.js';
import type { BootstrapMemoryRead } from '../bootstrap-memory.js';
import type { BootstrapRecommendation } from '../bootstrap-recommendations.js';
import type { BootstrapTaskRead } from '../bootstrap-tasks.js';

function snapshot(): ProjectSnapshot {
  return {
    requested: '/tmp/project',
    root: '/tmp/project',
    name: 'project',
    isGitRepository: true,
    branch: 'main',
    head: 'abc123',
    dirty: false,
    workspaceDigest: null,
    status: [],
    agents: [],
    docs: false,
    memory: { root: '/tmp/project/.agent-docs', exists: true, initialized: true },
    packageManager: null,
    packageScripts: [],
    manifests: [],
  };
}

function snapshotResult(
  overrides: Partial<ProjectSnapshotBudgetResult> = {},
): ProjectSnapshotBudgetResult {
  return {
    snapshot: snapshot(),
    workspace: {
      status: 'ok',
      digest: null,
      changedFiles: 0,
      bytesHashed: 0,
      fileLimit: 100,
      byteLimit: 1000,
      reason: null,
    },
    statusRawBytes: 0,
    statusRawByteLimit,
    statusRawTruncated: false,
    ...overrides,
  };
}

function memoryRead(overrides: Partial<BootstrapMemoryRead> = {}): BootstrapMemoryRead {
  return {
    state: 'valid',
    metadata: [],
    core: null,
    maintenance: null,
    discoveredMetadata: 0,
    bodyBytesRead: 0,
    ...overrides,
  };
}

function taskRead(overrides: Partial<BootstrapTaskRead> = {}): BootstrapTaskRead {
  return {
    state: 'ok',
    summaries: [],
    discovered: 0,
    active: 0,
    closed: 0,
    foreign: 0,
    unread: 0,
    omittedActive: 0,
    ledgersRead: 0,
    ledgerBytesRead: 0,
    budgetExhausted: false,
    ...overrides,
  };
}

function recommendation(index: number): BootstrapRecommendation {
  return {
    reference: `memory:distilled/item-${index}`,
    reasonCodes: ['core-active'],
    sources: ['core'],
    status: 'active',
    requiresReverification: false,
  };
}

function report(detail: 'brief' | 'full', count = 12): BootstrapReport {
  const recommendations = Array.from({ length: count }, (_, index) => recommendation(index));
  return assembleBootstrapReport({
    detail,
    skill: '/tmp/skill',
    route: null,
    snapshotResult: snapshotResult(),
    memory: memoryRead(),
    tasks: taskRead({
      summaries: Array.from({ length: count }, (_, index) => ({
        id: `task-${index}`,
        status: 'in_progress' as const,
        nextAction: `Continue task ${index}`,
        acceptanceSummary: {
          total: 1,
          passed: 0,
          pending: 1,
          failed: 0,
          inconclusive: 0,
          stale: 0,
        },
        evidenceFreshness: 'none' as const,
      })),
      discovered: count,
      active: count,
    }),
    recommendations,
    discoveredRecommendations: count,
    reasons: Array.from({ length: count }, (_, index) => `Reason ${index}`),
    budgetExhausted: [],
    ledgerLimit: 4,
    recommendationLimit: 8,
  });
}

test('fitOutputBudget keeps a small report intact and degrades large reports in order', () => {
  const small = report('brief', 1);
  assert.equal(fitOutputBudget(small, 32 * 1024, 400, briefReductions), false);
  assert.equal(small.memoryRecommendations.length, 1);

  const large = report('brief', 40);
  const degraded = fitOutputBudget(large, 8192, 300, briefReductions);
  assert.equal(degraded, true);
  const size = measure(serializeBootstrapReport(large));
  assert.ok(size.bytes <= 8192 - 64);
  assert.ok(size.lines <= 300 - 2);

  // A budget below the skeleton size drops every guidance field and emits the
  // guaranteed-minimal fail-closed report within the actual hard budget.
  const starved = report('brief', 40);
  assert.equal(fitOutputBudget(starved, 2048, 400, briefReductions), true);
  assert.deepEqual(starved.memoryRecommendations, []);
  assert.deepEqual(starved.taskSummaries, []);
  assert.equal('recommended' in starved.memory, false);
  const starvedSize = measure(serializeBootstrapReport(starved));
  assert.ok(starvedSize.bytes <= 2048);
  assert.ok(starvedSize.lines <= 400);

  const full = report('full', 40);
  assert.equal(fitOutputBudget(full, 2048, 400, fullReductions), true);
  assert.deepEqual(full.memoryRecommendations, []);
  assert.deepEqual(full.taskSummaries, []);
  const fullSize = measure(serializeBootstrapReport(full));
  assert.ok(fullSize.bytes <= 2048);
  assert.ok(fullSize.lines <= 400);
});

test('fitOutputBudget final guard keeps only the entry skeleton when reductions are not enough', () => {
  const stubborn = report('brief', 2);
  // A field no reduction touches keeps the report above the tiny budget.
  stubborn.projectSummary.root = 'x'.repeat(4096);
  const degraded = fitOutputBudget(stubborn, 2048, 20, briefReductions);
  assert.equal(degraded, true);
  assert.deepEqual(stubborn.memoryRecommendations, []);
  assert.deepEqual(stubborn.taskSummaries, []);
  assert.equal('recommended' in stubborn.memory, false);
  assert.equal(stubborn.reasons.length, 1);
  assert.match(stubborn.reasons[0] ?? '', /budget-exhausted/);
  // The long absolute path is bounded and the final serialization fits.
  assert.ok(stubborn.projectSummary.root.length <= 49);
  const stubbornSize = measure(serializeBootstrapReport(stubborn));
  assert.ok(stubbornSize.bytes <= 2048);
  assert.ok(stubbornSize.lines <= 20);

  const withRoute = report('brief', 2);
  withRoute.projectSummary.root = 'y'.repeat(4096);
  withRoute.route = {
    status: 'matched',
    intent: { requested: null, source: 'none', mentionedActions: [], negatedActions: [] },
    primaryPlaybook: 'change',
    load: [],
    reasoningModes: [
      {
        mode: 'systematic',
        activation: 'inferred',
        matchedSignals: ['fixture'],
        section: 'systematic',
        requiredArtifacts: [],
      },
    ],
    omittedRequiredTopics: [],
    omittedTopics: ['extra'],
    ask: null,
    continuation: null,
  };
  fitOutputBudget(withRoute, 2048, 20, briefReductions);
  assert.deepEqual(withRoute.route?.reasoningModes, []);
  assert.deepEqual(withRoute.route?.omittedTopics, []);
  const routeSize = measure(serializeBootstrapReport(withRoute));
  assert.ok(routeSize.bytes <= 2048);
  assert.ok(routeSize.lines <= 20);
});

test('collectBudgetExhaustion reports each exhausted budget with its reason', () => {
  const reasons: string[] = [];
  const exhausted = collectBudgetExhaustion(
    snapshotResult({
      statusRawBytes: statusRawByteLimit + 1,
      workspace: {
        status: 'budget-exhausted',
        digest: null,
        changedFiles: 0,
        bytesHashed: 0,
        fileLimit: 100,
        byteLimit: 1000,
        reason: 'Workspace digest budget-exhausted',
      },
    }),
    memoryRead({ discoveredMetadata: 100_000 }),
    taskRead({ budgetExhausted: true }),
    reasons,
  );
  assert.deepEqual(exhausted.sort(), [
    'memory-metadata',
    'status-raw',
    'task-ledger',
    'workspace-digest',
  ]);
  assert.ok(reasons.some((reason) => reason.includes('Status raw input budget-exhausted')));
  assert.ok(reasons.includes('Workspace digest budget-exhausted'));

  const unavailable: string[] = [];
  assert.deepEqual(
    collectBudgetExhaustion(
      snapshotResult({
        workspace: {
          status: 'unavailable',
          digest: null,
          changedFiles: 0,
          bytesHashed: 0,
          fileLimit: 100,
          byteLimit: 1000,
          reason: 'Git unavailable',
        },
      }),
      memoryRead(),
      taskRead(),
      unavailable,
    ),
    [],
  );
  assert.deepEqual(unavailable, ['Git unavailable']);

  const clean: string[] = [];
  assert.deepEqual(collectBudgetExhaustion(snapshotResult(), memoryRead(), taskRead(), clean), []);
  assert.deepEqual(clean, []);
});

test('final serialization stays within the real hard budget even with very long absolute paths', () => {
  const long = `/very/long/${'segment/'.repeat(20000)}project`;
  for (const detail of ['brief', 'full'] as const) {
    const maxBytes = detail === 'brief' ? 32 * 1024 : 256 * 1024;
    const maxLines = detail === 'brief' ? 400 : 4000;
    const reductions = detail === 'brief' ? briefReductions : fullReductions;
    const report_ = report(detail, 2);
    report_.projectSummary.root = long;
    report_.memory.root = `${long}/.agent-docs`;
    report_.skill = `${long}/SKILL.md`;
    report_.scan.maxOutputBytes = maxBytes;
    report_.scan.maxOutputLines = maxLines;
    report_.route = {
      status: 'matched',
      intent: { requested: null, source: 'none', mentionedActions: [], negatedActions: [] },
      primaryPlaybook: long,
      load: [long, long, long],
      reasoningModes: [],
      omittedRequiredTopics: [],
      omittedTopics: [],
      ask: null,
      continuation: null,
    };
    const degraded = fitOutputBudget(report_, maxBytes, maxLines, reductions);
    finalizeBootstrapReport(report_, {
      activeTasks: 0,
      discoveredRecommendations: 2,
      preliminaryTruncated: false,
      degraded,
    });
    const json = serializeBootstrapReport(report_);
    const size = measure(json);
    assert.ok(size.bytes <= maxBytes, `${detail} bytes`);
    assert.ok(size.lines <= maxLines, `${detail} lines`);
    assert.equal(report_.scan.outputBytes, size.bytes);
    assert.equal(report_.scan.outputLines, size.lines);
    assert.equal(report_.scan.outputCompact, true);
    assert.equal(report_.truncated, true);
    assert.equal(report_.route?.status, 'matched');
    assert.equal(report_.route?.primaryPlaybook, null);
    assert.deepEqual(report_.route?.load, []);
    assert.match(report_.route?.ask ?? '', /Stop and retry/u);
  }
});

test('finalizeBootstrapReport recomputes omission, truncation and the final output size', () => {
  const degraded = report('brief', 6);
  degraded.taskSummaries = degraded.taskSummaries.slice(0, 2);
  degraded.memoryRecommendations = degraded.memoryRecommendations.slice(0, 4);
  finalizeBootstrapReport(degraded, {
    activeTasks: 6,
    discoveredRecommendations: 6,
    preliminaryTruncated: false,
    degraded: true,
  });
  assert.equal(degraded.truncated, true);
  assert.ok(degraded.scan.budgetExhausted.includes('output'));
  assert.equal(degraded.omitted.activeTasks, 4);
  assert.equal(degraded.omitted.recommendations, 2);
  assert.ok(degraded.reasons.some((reason) => reason.includes('Output truncated')));
  const size = measure(serializeBootstrapReport(degraded));
  // The recorded size is the exact final serialization (fixed-point digits).
  assert.equal(degraded.scan.outputBytes, size.bytes);
  assert.equal(degraded.scan.outputLines, size.lines);
  assert.ok(degraded.scan.outputBytes > 0);
  assert.ok(degraded.scan.outputLines > 0);

  const intact = report('brief', 2);
  finalizeBootstrapReport(intact, {
    activeTasks: 2,
    discoveredRecommendations: 2,
    preliminaryTruncated: true,
    degraded: false,
  });
  assert.equal(intact.truncated, true);
  assert.equal(intact.omitted.activeTasks, 0);
  assert.equal(intact.omitted.recommendations, 0);
  assert.ok(!intact.scan.budgetExhausted.includes('output'));
});
