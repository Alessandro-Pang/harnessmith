import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo, first } from '../../../__tests__/helpers/harness.js';
import { taskProjectFixture as projectFixture } from '../../../__tests__/helpers/task-project.js';
import { resolveTaskRoot } from '../../../__tests__/helpers/task-store.js';
import { closeTask, initTask, taskStatus } from '../task.js';

function ledgerPath(
  runtime: ReturnType<typeof projectFixture>['runtime'],
  project: string,
  id: string,
) {
  return join(resolveTaskRoot(runtime, project), 'working', id, 'task.json');
}

test('legacy v1 string-evidence tasks are rejected with the stable unsupported-schema contract', () => {
  const { project, runtime } = projectFixture();
  const created = initTask(
    runtime,
    { project, id: 'legacy-v1', objective: 'Reject old task', acceptance: ['Verified'] },
    capturedIo(),
  );
  const path = ledgerPath(runtime, project, 'legacy-v1');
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
    /Unsupported schema for Task ledger: found 1, expected 4/,
  );
  assert.throws(
    () => taskStatus({ project }, capturedIo(), runtime),
    /Unsupported schema for Task ledger/,
  );
  assert.throws(
    () =>
      closeTask(
        { project, id: 'legacy-v1', summary: 'Old evidence is enough' },
        capturedIo(),
        runtime,
      ),
    /Unsupported schema for Task ledger/,
  );
  // The old ledger is never migrated, converted or deleted.
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).schemaVersion, 1);
});

test('legacy v2 evidence tasks are rejected with the stable unsupported-schema contract', () => {
  const { project, runtime } = projectFixture();
  const created = initTask(
    runtime,
    { project, id: 'legacy-v2', objective: 'Reject v2 task', acceptance: ['Verified'] },
    capturedIo(),
  );
  const path = ledgerPath(runtime, project, 'legacy-v2');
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
    /Unsupported schema for Task ledger: found 2, expected 4/,
  );
  assert.throws(
    () => taskStatus({ project }, capturedIo(), runtime),
    /Unsupported schema for Task ledger/,
  );
});

test('schemaVersion 3 ledgers are rejected outright without migration', () => {
  const { project, runtime } = projectFixture();
  const created = initTask(
    runtime,
    { project, id: 'legacy-v3', objective: 'Reject v3 task', acceptance: ['Safe'] },
    capturedIo(),
  );
  const path = ledgerPath(runtime, project, 'legacy-v3');
  const {
    projectId: _projectId,
    workspaceId: _workspaceId,
    blockedBy: _blockedBy,
    ...v3Base
  } = created;
  const legacyV3 = {
    ...v3Base,
    schemaVersion: 3,
    acceptance: [{ id: 'criterion-1', description: 'Safe', status: 'pending', evidence: [] }],
    checkpoints: [],
  };
  writeFileSync(path, `${JSON.stringify(legacyV3, null, 2)}\n`);

  assert.throws(
    () => taskStatus({ project, id: 'legacy-v3' }, capturedIo(), runtime),
    /Unsupported schema for Task ledger: found 3, expected 4/,
  );
  assert.throws(
    () => taskStatus({ project }, capturedIo(), runtime),
    /Unsupported schema for Task ledger/,
  );
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).schemaVersion, 3);
});

test('transitional string evidence under a v4 ledger is rejected by schema validation', () => {
  const { project, runtime } = projectFixture();
  const created = initTask(
    runtime,
    {
      project,
      id: 'transitional-evidence',
      objective: 'Reject transitional task',
      acceptance: ['Safe'],
    },
    capturedIo(),
  );
  const path = ledgerPath(runtime, project, 'transitional-evidence');
  const transitional = {
    ...created,
    checkpoints: [
      {
        time: created.updated,
        summary: 'Written by a transitional implementation',
        evidence: ['test:old-run'],
      },
    ],
  };
  writeFileSync(path, `${JSON.stringify(transitional, null, 2)}\n`);

  assert.throws(
    () => taskStatus({ project, id: 'transitional-evidence' }, capturedIo(), runtime),
    /Invalid task schema/,
  );
});

test('schemaVersion 4 ledgers reject legacy evidence objects', () => {
  const { project, runtime } = projectFixture();
  const created = initTask(
    runtime,
    {
      project,
      id: 'legacy-evidence-v4',
      objective: 'Reject legacy evidence',
      acceptance: ['Safe'],
    },
    capturedIo(),
  );
  const path = ledgerPath(runtime, project, 'legacy-evidence-v4');
  const stored = JSON.parse(readFileSync(path, 'utf8'));
  stored.acceptance[0].evidence = [
    {
      type: 'legacy',
      producer: 'legacy',
      verificationPassed: false,
      taskId: 'legacy-evidence-v4',
      criterionId: 'criterion-1',
      reference: 'old-log',
      recordedAt: created.updated,
      cwd: project,
      workspaceId: created.workspaceId,
      head: created.baseline.head,
      workspaceDigest: null,
      scopeDigests: [],
    },
  ];
  writeFileSync(path, `${JSON.stringify(stored, null, 2)}\n`);

  assert.throws(
    () => taskStatus({ project, id: 'legacy-evidence-v4' }, capturedIo(), runtime),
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
  const path = ledgerPath(runtime, project, 'malformed');
  const malformed = JSON.parse(readFileSync(path, 'utf8'));
  malformed.acceptance[0].description = '';
  writeFileSync(path, `${JSON.stringify(malformed, null, 2)}\n`);

  assert.throws(
    () => taskStatus({ project, id: 'malformed' }, capturedIo(), runtime),
    /Invalid task schema/,
  );
  assert.throws(() => taskStatus({ project }, capturedIo(), runtime), /Invalid task schema/);
});
