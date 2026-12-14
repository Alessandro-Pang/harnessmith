import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { centralProjectFixture } from '../../../__tests__/helpers/central-project-memory.js';
import { capturedIo, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { storageFixture, testDocument } from '../../../__tests__/helpers/memory-storage.js';
import {
  type BootstrapBriefReport,
  type BootstrapReport,
  bootstrapBriefOutputByteLimit,
  bootstrapBriefOutputLineLimit,
  bootstrapProject,
  briefReductions,
  fitOutputBudget,
} from '../../../commands/bootstrap/bootstrap.js';
import { initTask } from '../../../commands/task/task.js';
import type { ProjectSnapshot } from '../../../types.js';
import { projectMemorySnapshot } from '../../memory/project/project-memory-snapshot.js';
import { maximumStorageBodyBytes } from '../../memory/storage/storage-body.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../memory/storage/write/write-validated.js';
import {
  projectSnapshotWithBudget,
  statusRawByteLimit,
  workspaceDigestByteLimit,
  workspaceDigestFileLimit,
} from '../../workspace/project-snapshot.js';
import { bootstrapMemoryBodyByteLimit, readBootstrapMemory } from '../bootstrap-memory.js';
import {
  bootstrapBriefTaskLedgerLimit,
  bootstrapTaskLedgerByteLimit,
  readBootstrapTasks,
} from '../bootstrap-tasks.js';

function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function oversizedBrief(): BootstrapBriefReport {
  const long = 'x'.repeat(200);
  return {
    version: 3,
    detail: 'brief',
    skill: '/skill/SKILL.md',
    route: {
      status: 'matched',
      intent: { requested: 'change', source: 'explicit', mentionedActions: [], negatedActions: [] },
      primaryPlaybook: '/docs/playbooks/change.md',
      load: ['/docs/core/execution-loop.md', '/docs/playbooks/change.md'],
      reasoningModes: [],
      omittedRequiredTopics: [],
      omittedTopics: [],
      ask: null,
      continuation: null,
    },
    projectSummary: {
      root: '/project',
      branch: 'main',
      head: 'abc123',
      dirty: false,
      workspaceDigest: `sha256:${'0'.repeat(64)}`,
      statusCount: 0,
    },
    taskState: 'ok',
    taskSummaries: Array.from({ length: 60 }, (_, index) => ({
      id: `task-${index}`,
      status: 'in_progress' as const,
      nextAction: long,
      acceptanceSummary: { total: 1, passed: 0, pending: 1, failed: 0, inconclusive: 0, stale: 0 },
      evidenceFreshness: 'none' as const,
    })),
    memory: {
      state: 'valid',
      root: '/project/.agent-docs',
    },
    memoryRecommendations: Array.from({ length: 60 }, (_, index) => ({
      reference: `memory:content/x/mem_${index}`,
      reasonCodes: ['core-active' as const],
      requiresReverification: false,
    })),
    scan: {
      maxMetadata: 256,
      maxTasks: 4,
      maxRecommendations: 8,
      maxOutputBytes: bootstrapBriefOutputByteLimit,
      maxOutputLines: bootstrapBriefOutputLineLimit,
      discoveredMetadata: 60,
      discoveredTasks: 60,
      activeTasks: 60,
      closedTasks: 0,
      foreignTasks: 0,
      unreadTasks: 0,
      discoveredRecommendations: 60,
      outputBytes: 0,
      outputLines: 0,
      outputCompact: false,
      memoryBodyBytesRead: 0,
      memoryBodyByteLimit: 4 * 1024 * 1024,
      taskLedgerBytesRead: 0,
      taskLedgerByteLimit: bootstrapTaskLedgerByteLimit,
      statusRawBytes: 0,
      statusRawByteLimit,
      statusRawTruncated: false,
      workspaceChangedFiles: 0,
      workspaceFileLimit: workspaceDigestFileLimit,
      workspaceBytesHashed: 0,
      workspaceByteLimit: workspaceDigestByteLimit,
      budgetExhausted: [],
    },
    omitted: { sections: [], activeTasks: 0, recommendations: 0 },
    truncated: false,
    reasons: Array.from({ length: 400 }, () => long),
  };
}

test('brief output fitter enforces the 32 KiB / 400 line hard budget with stable degradation', () => {
  const report = oversizedBrief();
  const before = Buffer.byteLength(JSON.stringify(report, null, 2), 'utf8');
  assert.ok(before > bootstrapBriefOutputByteLimit, 'fixture must start oversized');

  const degraded = fitOutputBudget(
    report as BootstrapReport,
    bootstrapBriefOutputByteLimit,
    bootstrapBriefOutputLineLimit,
    briefReductions,
  );
  const json = JSON.stringify(report, null, 2);
  assert.equal(degraded, true);
  assert.ok(Buffer.byteLength(json, 'utf8') <= bootstrapBriefOutputByteLimit);
  assert.ok(json.split('\n').length <= bootstrapBriefOutputLineLimit);
  // Entry-essential fields survive degradation.
  assert.equal(report.skill, '/skill/SKILL.md');
  assert.deepEqual(report.route?.load, [
    '/docs/core/execution-loop.md',
    '/docs/playbooks/change.md',
  ]);
  assert.equal(report.projectSummary.root, '/project');
  assert.equal(report.route?.ask, null);
});

test('brief output fitter leaves a small report untouched', () => {
  const report = oversizedBrief();
  report.taskSummaries = [];
  report.memoryRecommendations = [];
  report.reasons = [];
  const degraded = fitOutputBudget(
    report as BootstrapReport,
    bootstrapBriefOutputByteLimit,
    bootstrapBriefOutputLineLimit,
    briefReductions,
  );
  assert.equal(degraded, false);
});

test('workspace digest budget is 5000 files / 32 MiB and status raw input is 1 MiB', () => {
  assert.equal(workspaceDigestFileLimit, 5000);
  assert.equal(workspaceDigestByteLimit, 32 * 1024 * 1024);
  assert.equal(statusRawByteLimit, 1024 * 1024);
});

test('workspace digest is computed once and shared through the snapshot report', () => {
  const root = tempRoot('kyrbis-ws-budget-');
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  execFileSync('git', ['-C', project, 'init', '-q']);
  execFileSync('git', ['-C', project, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', project, 'config', 'user.name', 'Test']);
  writeFileSync(join(project, 'tracked.txt'), 'base');
  execFileSync('git', ['-C', project, 'add', '.']);
  execFileSync('git', ['-C', project, 'commit', '-qm', 'base']);

  const clean = projectSnapshotWithBudget(project);
  assert.equal(clean.workspace.status, 'ok');
  assert.equal(clean.workspace.changedFiles, 0);
  assert.equal(clean.snapshot.workspaceDigest, clean.workspace.digest);
  assert.match(clean.snapshot.workspaceDigest ?? '', /^sha256:[0-9a-f]{64}$/);

  writeFileSync(join(project, 'untracked.txt'), 'dirty');
  const dirty = projectSnapshotWithBudget(project);
  assert.equal(dirty.snapshot.dirty, true);
  assert.equal(dirty.workspace.changedFiles, 1);
  assert.equal(dirty.snapshot.workspaceDigest, dirty.workspace.digest);
  assert.notEqual(dirty.workspace.digest, clean.workspace.digest);
});

test('task active-summary cap bounds brief summaries and reports budget-exhausted, not a fake empty result', () => {
  const fixture = centralProjectFixture();
  // Six active ledgers: the brief cap summarizes four and discloses two omitted
  // active Tasks. Closed/foreign reads never consume these active slots.
  for (let index = 0; index < 6; index += 1) {
    initTask(
      fixture.runtime,
      {
        project: fixture.projectRoot,
        id: `task-${index}`,
        objective: `Objective ${index}`,
        acceptance: ['Done'],
      },
      capturedIo(),
    );
  }
  const snapshot = { root: fixture.projectRoot } as ProjectSnapshot;
  const reasons: string[] = [];

  const read = readBootstrapTasks(
    fixture.runtime,
    snapshot,
    reasons,
    bootstrapBriefTaskLedgerLimit,
  );

  assert.equal(read.discovered, 6);
  assert.equal(read.active, 6);
  assert.equal(read.ledgersRead, 6);
  assert.equal(read.summaries.length, bootstrapBriefTaskLedgerLimit);
  assert.equal(read.omittedActive, 2);
  assert.equal(read.budgetExhausted, true);
  assert.equal(read.state, 'ok');
  assert.ok(reasons.some((reason) => /budget-exhausted: 6 active, 4 summarized/.test(reason)));
});

test('task guidance skips a checkout without a central binding and never reads checkout .agent-docs', () => {
  const root = tempRoot('kyrbis-task-skip-');
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  const runtime = harnessRuntime(root);
  const snapshot = { root: project } as ProjectSnapshot;
  const unbound = readBootstrapTasks(runtime, snapshot, [], bootstrapBriefTaskLedgerLimit);
  assert.equal(unbound.state, 'skipped');
  assert.equal(unbound.discovered, 0);
  assert.deepEqual(unbound.summaries, []);

  // A checkout-local ledger must never become a Task fallback source: an
  // occupied projection path without a binding is a conflict, not a read.
  const localWorking = join(project, '.agent-docs', 'working', 'local-task');
  mkdirSync(localWorking, { recursive: true });
  writeFileSync(join(localWorking, 'task.json'), '{}');
  const reasons: string[] = [];
  const read = readBootstrapTasks(runtime, snapshot, reasons, bootstrapBriefTaskLedgerLimit);
  assert.equal(read.state, 'inconclusive');
  assert.equal(read.discovered, 0);
  assert.deepEqual(read.summaries, []);
  assert.ok(reasons.some((reason) => reason.includes('central project context is conflict')));
});

test('brief reports its output and computation budgets and the Memory body bytes it read', () => {
  const fixture = storageFixture();
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    for (let index = 0; index < 12; index += 1) {
      writeValidatedDocument(
        root,
        db,
        testDocument(fixture.namespace, { title: `Active ${index}` }),
        { now },
      );
    }
  });
  const io = capturedIo();
  const report = bootstrapProject(fixture.runtime, fixture.projectRoot, { json: true }, io);

  assert.equal(report.scan.maxOutputBytes, bootstrapBriefOutputByteLimit);
  assert.equal(report.scan.maxOutputLines, bootstrapBriefOutputLineLimit);
  assert.ok(report.scan.outputBytes <= bootstrapBriefOutputByteLimit);
  assert.ok(report.scan.outputLines <= bootstrapBriefOutputLineLimit);
  // The report discloses the bytes the consistency walk actually read; the
  // advertised budget is enforced, never a hardcoded zero.
  assert.ok(report.scan.memoryBodyBytesRead > 0);
  assert.ok(
    report.scan.memoryBodyBytesRead <= report.scan.memoryBodyByteLimit + maximumStorageBodyBytes,
  );
  assert.equal(report.scan.memoryBodyByteLimit, 4 * 1024 * 1024);
  assert.equal(report.scan.maxMetadata, 256);
  assert.equal(report.scan.maxRecommendations, 8);
  assert.ok(report.memoryRecommendations.length <= 8);
  // The emitted JSON is exactly the bounded document, never an oversized dump.
  const emitted = io.logs[0] ?? '';
  assert.ok(Buffer.byteLength(emitted, 'utf8') <= bootstrapBriefOutputByteLimit);
  assert.equal(JSON.stringify(report).includes('Fixture conclusion.'), false);
});

test('Memory computation budget caps SQL candidates and recommendations at scale', () => {
  const fixture = storageFixture();
  const documents = 260; // beyond the 256-row SQL candidate budget
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    for (let index = 0; index < documents; index += 1) {
      writeValidatedDocument(
        root,
        db,
        testDocument(fixture.namespace, { title: `Scale ${index}` }),
        { now },
      );
    }
  });
  const reasons: string[] = [];
  const snapshot = projectSnapshotWithBudget(fixture.projectRoot, {
    runtime: fixture.runtime,
    memorySnapshot: projectMemorySnapshot,
  }).snapshot;
  const memory = readBootstrapMemory(fixture.runtime, snapshot, reasons);
  assert.equal(memory.discoveredMetadata, documents);
  assert.ok(memory.metadata.length <= 64);
  assert.ok(
    reasons.some((reason) => /budget-exhausted: 260 documents, 256 row budget/.test(reason)),
  );

  const report = bootstrapProject(
    fixture.runtime,
    fixture.projectRoot,
    { json: true },
    capturedIo(),
  );
  assert.equal(report.scan.discoveredMetadata, documents);
  assert.ok(report.scan.budgetExhausted.includes('memory-metadata'));
  assert.ok(report.memoryRecommendations.length <= 8);
  assert.ok(report.scan.outputBytes <= bootstrapBriefOutputByteLimit);
  assert.ok(report.scan.outputLines <= bootstrapBriefOutputLineLimit);
  assert.ok(report.scan.memoryBodyBytesRead > 0);
  assert.ok(
    report.scan.memoryBodyBytesRead <= report.scan.memoryBodyByteLimit + maximumStorageBodyBytes,
  );
  assert.equal(report.truncated, true);
});

test('bootstrap stops reading Memory bodies at its byte budget and stays inconclusive', () => {
  const fixture = storageFixture();
  const bigBody = `# 结论\n\n${'x'.repeat(1_500_000)}\n`;
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) => {
    for (let index = 0; index < 3; index += 1) {
      writeValidatedDocument(
        root,
        db,
        testDocument(fixture.namespace, { title: `Big ${index}` }, bigBody),
        { now },
      );
    }
  });

  const reasons: string[] = [];
  const snapshot = projectSnapshotWithBudget(fixture.projectRoot, {
    runtime: fixture.runtime,
    memorySnapshot: projectMemorySnapshot,
  }).snapshot;
  const memory = readBootstrapMemory(fixture.runtime, snapshot, reasons);

  assert.equal(memory.state, 'inconclusive');
  assert.ok(memory.bodyBytesRead > 0);
  assert.ok(memory.bodyBytesRead <= bootstrapMemoryBodyByteLimit + maximumStorageBodyBytes);
  assert.ok(reasons.some((reason) => /byte budget exhausted/u.test(reason)));
});
