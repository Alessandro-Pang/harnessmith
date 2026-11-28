import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { closeTask, initTask, taskStatus } from '../commands/task/task.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { capturedIo, first } from './helpers/harness.js';
import { taskProjectFixture as projectFixture } from './helpers/task-project.js';

test('legacy v1 string-evidence tasks are rejected by schema validation', () => {
  const { project, runtime } = projectFixture();
  const created = initTask(
    runtime,
    { project, id: 'legacy-v1', objective: 'Reject old task', acceptance: ['Verified'] },
    capturedIo(),
  );
  const path = join(resolveMemoryRoot(runtime, project), 'working', 'legacy-v1', 'task.json');
  const legacy = {
    ...created,
    schemaVersion: 1,
    acceptance: [
      {
        ...first(created.acceptance),
        status: 'passed',
        evidence: ['test:old-run'],
      },
    ],
    checkpoints: [
      {
        time: created.updated,
        summary: 'Old checkpoint',
        evidence: ['log:old-run'],
      },
    ],
  };
  writeFileSync(path, `${JSON.stringify(legacy, null, 2)}\n`);

  assert.throws(
    () => taskStatus({ project, id: 'legacy-v1' }, capturedIo(), runtime),
    /Invalid task schema/,
  );
  assert.throws(() => taskStatus({ project }, capturedIo(), runtime), /Invalid task schema/);
  assert.throws(
    () =>
      closeTask(
        { project, id: 'legacy-v1', summary: 'Old evidence is enough' },
        capturedIo(),
        runtime,
      ),
    /Invalid task schema/,
  );
});

test('legacy v2 evidence tasks are rejected by schema validation', () => {
  const { project, runtime } = projectFixture();
  const created = initTask(
    runtime,
    { project, id: 'legacy-v2', objective: 'Reject v2 task', acceptance: ['Verified'] },
    capturedIo(),
  );
  const path = join(resolveMemoryRoot(runtime, project), 'working', 'legacy-v2', 'task.json');
  const common = {
    recordedAt: created.updated,
    cwd: project,
    head: created.baseline.head,
    workspaceDigest: null,
  };
  const legacyV2 = {
    ...created,
    schemaVersion: 2,
    acceptance: [
      {
        ...first(created.acceptance),
        status: 'passed',
        evidence: [
          { ...common, type: 'test', command: 'old-test', exitCode: 0 },
          {
            ...common,
            type: 'file',
            reference: 'old.txt',
            artifactDigest: `sha256:${'a'.repeat(64)}`,
          },
          { ...common, type: 'browser', tool: 'old-browser', result: 'observed', host: 'old-host' },
          { ...common, type: 'legacy', reference: 'old-log' },
        ],
      },
    ],
    checkpoints: [
      {
        time: created.updated,
        summary: 'Old observation',
        evidence: [{ ...common, type: 'observation', tool: 'human', result: 'reviewed' }],
      },
    ],
  };
  writeFileSync(path, `${JSON.stringify(legacyV2, null, 2)}\n`);

  assert.throws(
    () => taskStatus({ project, id: 'legacy-v2' }, capturedIo(), runtime),
    /Invalid task schema/,
  );
  assert.throws(() => taskStatus({ project }, capturedIo(), runtime), /Invalid task schema/);
});

test('transitional v3 string evidence is rejected by schema validation', () => {
  const { project, runtime } = projectFixture();
  const created = initTask(
    runtime,
    { project, id: 'transitional-v3', objective: 'Reject transitional task', acceptance: ['Safe'] },
    capturedIo(),
  );
  const path = join(resolveMemoryRoot(runtime, project), 'working', 'transitional-v3', 'task.json');
  const transitional = {
    ...created,
    checkpoints: [
      {
        time: created.updated,
        summary: 'Written by the transitional v3 implementation',
        evidence: ['test:old-run'],
      },
    ],
  };
  writeFileSync(path, `${JSON.stringify(transitional, null, 2)}\n`);

  assert.throws(
    () => taskStatus({ project, id: 'transitional-v3' }, capturedIo(), runtime),
    /Invalid task schema/,
  );
});

test('schemaVersion 3 ledgers reject legacy evidence objects', () => {
  const { project, runtime } = projectFixture();
  const created = initTask(
    runtime,
    {
      project,
      id: 'legacy-evidence-v3',
      objective: 'Reject legacy evidence',
      acceptance: ['Safe'],
    },
    capturedIo(),
  );
  const path = join(
    resolveMemoryRoot(runtime, project),
    'working',
    'legacy-evidence-v3',
    'task.json',
  );
  const stored = JSON.parse(readFileSync(path, 'utf8'));
  stored.acceptance[0].evidence = [
    {
      type: 'legacy',
      producer: 'legacy',
      verificationPassed: false,
      taskId: 'legacy-evidence-v3',
      criterionId: 'criterion-1',
      reference: 'old-log',
      recordedAt: created.updated,
      cwd: project,
      head: created.baseline.head,
      workspaceDigest: null,
      scopeDigests: [],
    },
  ];
  writeFileSync(path, `${JSON.stringify(stored, null, 2)}\n`);

  assert.throws(
    () => taskStatus({ project, id: 'legacy-evidence-v3' }, capturedIo(), runtime),
    /Invalid task schema/,
  );
});

test('task status validates malformed task schemas for direct and list reads', () => {
  const { project, runtime } = projectFixture();
  initTask(
    runtime,
    { project, id: 'malformed', objective: 'Reject bad ledgers', acceptance: ['Valid schema'] },
    capturedIo(),
  );
  const path = join(resolveMemoryRoot(runtime, project), 'working', 'malformed', 'task.json');
  const malformed = JSON.parse(readFileSync(path, 'utf8'));
  malformed.acceptance[0].description = '';
  writeFileSync(path, `${JSON.stringify(malformed, null, 2)}\n`);

  assert.throws(
    () => taskStatus({ project, id: 'malformed' }, capturedIo(), runtime),
    /Invalid task schema/,
  );
  assert.throws(() => taskStatus({ project }, capturedIo(), runtime), /Invalid task schema/);
});
