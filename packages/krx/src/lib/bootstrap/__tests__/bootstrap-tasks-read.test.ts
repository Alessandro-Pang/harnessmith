import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { centralProjectFixture } from '../../../__tests__/helpers/central-project-memory.js';
import { capturedIo } from '../../../__tests__/helpers/harness.js';
import { taskProjectFixture } from '../../../__tests__/helpers/task-project.js';
import { resolveTaskRoot } from '../../../__tests__/helpers/task-store.js';
import { initTask } from '../../../commands/task/task.js';
import type { ProjectSnapshot } from '../../../types.js';
import { taskPath } from '../../task/task-store.js';
import { bootstrapBriefTaskLedgerLimit, readBootstrapTasks } from '../bootstrap-tasks.js';

function snapshotFor(project: string, memoryRoot: string, initialized = true): ProjectSnapshot {
  return {
    requested: project,
    root: project,
    name: 'project',
    isGitRepository: true,
    branch: null,
    head: null,
    dirty: null,
    workspaceDigest: null,
    status: [],
    agents: [],
    docs: false,
    memory: { root: memoryRoot, exists: initialized, initialized },
    packageManager: null,
    packageScripts: [],
    manifests: [],
  };
}

function init(
  runtime: ReturnType<typeof taskProjectFixture>['runtime'],
  project: string,
  id: string,
) {
  return initTask(
    runtime,
    { project, id, objective: `Objective ${id}`, acceptance: ['Done'] },
    capturedIo(),
  );
}

test('bootstrap task read skips unbound checkouts and reads the empty central Task root as ok', () => {
  const { project, runtime } = taskProjectFixture();
  // No central binding: the checkout-local projection path is never a fallback.
  const skipped = readBootstrapTasks(
    runtime,
    snapshotFor(project, join(project, '.agent-docs')),
    [],
    4,
  );
  assert.equal(skipped.state, 'skipped');
  assert.deepEqual(skipped.summaries, []);

  const bound = centralProjectFixture();
  const empty = readBootstrapTasks(
    bound.runtime,
    snapshotFor(bound.projectRoot, bound.memoryRoot),
    [],
    4,
  );
  assert.equal(empty.state, 'ok');
  assert.equal(empty.discovered, 0);
  assert.equal(empty.budgetExhausted, false);
});

test('bootstrap task read summarizes active tasks and filters closed ones', () => {
  const { project, runtime } = taskProjectFixture();
  init(runtime, project, 'active-task');
  init(runtime, project, 'closed-task');
  const taskRoot = resolveTaskRoot(runtime, project);
  const closedPath = taskPath(project, 'closed-task', taskRoot);
  const closedLedger = JSON.parse(readFileSync(closedPath, 'utf8'));
  closedLedger.status = 'superseded';
  writeFileSync(closedPath, `${JSON.stringify(closedLedger, null, 2)}\n`);
  const reasons: string[] = [];
  const result = readBootstrapTasks(runtime, snapshotFor(project, taskRoot), reasons, 4);
  assert.equal(result.state, 'ok');
  assert.equal(result.discovered, 2);
  assert.equal(result.ledgersRead, 2);
  assert.deepEqual(reasons, []);
  assert.equal(result.summaries.length, 1);
  const summary = result.summaries[0];
  assert.ok(summary);
  assert.equal(summary.id, 'active-task');
  assert.equal(summary.status, 'in_progress');
  assert.equal(summary.acceptanceSummary.total, 1);
  assert.equal(summary.acceptanceSummary.pending, 1);
  assert.equal(summary.evidenceFreshness, 'none');
  assert.equal(typeof summary.nextAction, 'string');
});

test('bootstrap task read caps active summaries with a stable budget reason', () => {
  const { project, runtime } = taskProjectFixture();
  for (let index = 0; index < bootstrapBriefTaskLedgerLimit + 2; index += 1) {
    init(runtime, project, `task-${index}`);
  }
  const taskRoot = resolveTaskRoot(runtime, project);
  const reasons: string[] = [];
  const result = readBootstrapTasks(
    runtime,
    snapshotFor(project, taskRoot),
    reasons,
    bootstrapBriefTaskLedgerLimit,
  );
  assert.equal(result.discovered, bootstrapBriefTaskLedgerLimit + 2);
  assert.equal(result.active, bootstrapBriefTaskLedgerLimit + 2);
  // Every candidate is classified; the cap bounds active summaries only.
  assert.equal(result.ledgersRead, bootstrapBriefTaskLedgerLimit + 2);
  assert.equal(result.summaries.length, bootstrapBriefTaskLedgerLimit);
  assert.equal(result.omittedActive, 2);
  assert.equal(result.budgetExhausted, true);
  assert.ok(reasons.some((reason) => reason.includes('Task ledger budget-exhausted')));
});

test('bootstrap task read marks broken, secret and foreign ledgers without failing the checkout', () => {
  const { project, runtime } = taskProjectFixture();
  init(runtime, project, 'healthy');
  init(runtime, project, 'broken');
  init(runtime, project, 'secretive');
  init(runtime, project, 'foreign');
  const taskRoot = resolveTaskRoot(runtime, project);

  writeFileSync(taskPath(project, 'broken', taskRoot), '{broken json');
  const secretLedger = JSON.parse(readFileSync(taskPath(project, 'secretive', taskRoot), 'utf8'));
  secretLedger.objective = 'Use AKIAIOSFODNN7EXAMPLE for the deploy';
  writeFileSync(
    taskPath(project, 'secretive', taskRoot),
    `${JSON.stringify(secretLedger, null, 2)}\n`,
  );
  const foreignLedger = JSON.parse(readFileSync(taskPath(project, 'foreign', taskRoot), 'utf8'));
  foreignLedger.projectRoot = join(project, '..', 'other-checkout');
  writeFileSync(
    taskPath(project, 'foreign', taskRoot),
    `${JSON.stringify(foreignLedger, null, 2)}\n`,
  );

  const reasons: string[] = [];
  const result = readBootstrapTasks(runtime, snapshotFor(project, taskRoot), reasons, 8);
  assert.equal(result.state, 'inconclusive');
  assert.ok(reasons.some((reason) => reason.includes('Task ledger inconclusive (broken)')));
  assert.ok(reasons.some((reason) => reason.includes('Task ledger inconclusive (secretive)')));
  assert.ok(!reasons.some((reason) => reason.includes('AKIAIOSFODNN7EXAMPLE')));
  assert.deepEqual(
    result.summaries.map((summary) => summary.id),
    ['healthy'],
  );
});

test('bootstrap task read truncates overlong next actions and reports discovery failures', () => {
  const { project, runtime } = taskProjectFixture();
  init(runtime, project, 'long-next');
  const taskRoot = resolveTaskRoot(runtime, project);
  const ledgerPath = taskPath(project, 'long-next', taskRoot);
  const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  ledger.nextAction = 'n'.repeat(600);
  writeFileSync(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`);
  const result = readBootstrapTasks(runtime, snapshotFor(project, taskRoot), [], 4);
  const summary = result.summaries.find((entry) => entry.id === 'long-next');
  assert.ok(summary);
  assert.equal(summary.nextAction.length, 513);
  assert.ok(summary.nextAction.endsWith('…'));

  // An oversized ledger trips the shared byte budget before any read.
  const { project: otherProject, runtime: otherRuntime } = taskProjectFixture();
  init(otherRuntime, otherProject, 'victim');
  const otherRoot = resolveTaskRoot(otherRuntime, otherProject);
  writeFileSync(taskPath(otherProject, 'victim', otherRoot), 'x'.repeat(3 * 1024 * 1024));
  const oversizedReasons: string[] = [];
  const oversized = readBootstrapTasks(
    otherRuntime,
    snapshotFor(otherProject, otherRoot),
    oversizedReasons,
    4,
  );
  assert.equal(oversized.state, 'ok');
  assert.equal(oversized.budgetExhausted, true);
  assert.equal(oversized.ledgersRead, 0);
  assert.deepEqual(oversized.summaries, []);
});

test('one active plus one closed is neither omitted nor truncated', () => {
  const { project, runtime } = taskProjectFixture();
  init(runtime, project, 'active-task');
  init(runtime, project, 'closed-task');
  const taskRoot = resolveTaskRoot(runtime, project);
  const closedPath = taskPath(project, 'closed-task', taskRoot);
  const closedLedger = JSON.parse(readFileSync(closedPath, 'utf8'));
  closedLedger.status = 'superseded';
  writeFileSync(closedPath, `${JSON.stringify(closedLedger, null, 2)}\n`);
  const reasons: string[] = [];
  const result = readBootstrapTasks(runtime, snapshotFor(project, taskRoot), reasons, 4);
  assert.equal(result.discovered, 2);
  assert.equal(result.active, 1);
  assert.equal(result.closed, 1);
  assert.equal(result.foreign, 0);
  assert.equal(result.unread, 0);
  assert.equal(result.omittedActive, 0);
  assert.equal(result.budgetExhausted, false);
  assert.deepEqual(reasons, []);
  assert.deepEqual(
    result.summaries.map((summary) => summary.id),
    ['active-task'],
  );
});

test('four newer closed ledgers never squeeze out a later active summary', () => {
  const { project, runtime } = taskProjectFixture();
  // Active first (older mtime); four closed touched afterwards sort ahead of it.
  init(runtime, project, 'active-task');
  const taskRoot = resolveTaskRoot(runtime, project);
  for (let index = 0; index < 4; index += 1) {
    init(runtime, project, `closed-${index}`);
    const path = taskPath(project, `closed-${index}`, taskRoot);
    const ledger = JSON.parse(readFileSync(path, 'utf8'));
    ledger.status = 'superseded';
    writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`);
  }
  const reasons: string[] = [];
  const result = readBootstrapTasks(runtime, snapshotFor(project, taskRoot), reasons, 4);
  assert.equal(result.discovered, 5);
  assert.equal(result.closed, 4);
  assert.equal(result.active, 1);
  assert.equal(result.omittedActive, 0);
  assert.equal(result.budgetExhausted, false);
  assert.deepEqual(
    result.summaries.map((summary) => summary.id),
    ['active-task'],
  );
});

test('foreign checkout ledgers are counted separately and never become active summaries', () => {
  const { project, runtime } = taskProjectFixture();
  init(runtime, project, 'active-task');
  init(runtime, project, 'foreign-task');
  const taskRoot = resolveTaskRoot(runtime, project);
  const foreignPath = taskPath(project, 'foreign-task', taskRoot);
  const foreignLedger = JSON.parse(readFileSync(foreignPath, 'utf8'));
  foreignLedger.projectRoot = join(project, '..', 'other-checkout');
  writeFileSync(foreignPath, `${JSON.stringify(foreignLedger, null, 2)}\n`);
  const result = readBootstrapTasks(runtime, snapshotFor(project, taskRoot), [], 4);
  assert.equal(result.discovered, 2);
  assert.equal(result.foreign, 1);
  assert.equal(result.active, 1);
  assert.equal(result.omittedActive, 0);
  assert.equal(result.budgetExhausted, false);
  assert.deepEqual(
    result.summaries.map((summary) => summary.id),
    ['active-task'],
  );
});

test.skipIf(process.platform === 'win32')(
  'bootstrap task read reports discovery failures as inconclusive',
  () => {
    const { project, runtime } = taskProjectFixture();
    init(runtime, project, 'hidden');
    const taskRoot = resolveTaskRoot(runtime, project);
    const working = join(taskRoot, 'working');
    chmodSync(working, 0o000);
    try {
      const reasons: string[] = [];
      const result = readBootstrapTasks(runtime, snapshotFor(project, taskRoot), reasons, 4);
      assert.equal(result.state, 'inconclusive');
      assert.ok(reasons.some((reason) => reason.includes('Active tasks inconclusive')));
    } finally {
      chmodSync(working, 0o700);
    }
  },
);
