import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { route } from '../../commands/routing/route.js';
import { initTask } from '../../commands/task/task.js';
import { validate } from '../../commands/validate.js';
import { taskPath } from '../../lib/task/task-store.js';
import type { ValidationReport } from '../../types.js';
import { capturedIo, harnessRuntime, sourceHarnessRoot } from '../helpers/harness.js';
import { taskProjectFixture } from '../helpers/task-project.js';
import { resolveTaskRoot } from '../helpers/task-store.js';

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'krx-validate-route-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function reportOf(io: ReturnType<typeof capturedIo>): ValidationReport {
  return JSON.parse(io.logs.join('\n')) as ValidationReport;
}

test('validate passes the source runtime and renders text and JSON reports', () => {
  const runtime = harnessRuntime(tempRoot());
  const json = capturedIo();
  assert.equal(validate(runtime, { json: true }, json), 0);
  const report = reportOf(json);
  assert.equal(report.valid, true);
  assert.ok(report.checks.some((check) => check.id === 'cli-entry' && check.status === 'passed'));
  assert.ok(
    report.checks.some((check) => check.id === 'harness-manifest' && check.status === 'passed'),
  );

  const text = capturedIo();
  assert.equal(validate(runtime, {}, text), 0);
  assert.match(text.logs.at(-1) ?? '', /Validation: \d+ passed, \d+ warning, 0 failed/);
  assert.ok(!text.logs.some((line) => line.startsWith('FAILED')));
});

test('validate reports missing, malformed and incompatible harness manifests', () => {
  const root = tempRoot();
  const missing = harnessRuntime(root, { harnessRoot: join(root, 'absent-harness') });
  const missingIo = capturedIo();
  assert.equal(validate(missing, { json: true }, missingIo), 1);
  assert.ok(
    reportOf(missingIo).checks.some(
      (check) =>
        check.id === 'harness-manifest' && check.message.includes('Missing harness manifest'),
    ),
  );

  const harnessRoot = join(root, 'harness');
  mkdirSync(harnessRoot, { recursive: true });
  const runtime = harnessRuntime(root, { harnessRoot, docsRoot: join(sourceHarnessRoot, 'docs') });
  writeFileSync(join(harnessRoot, 'manifest.json'), '{broken');
  const invalidIo = capturedIo();
  assert.equal(validate(runtime, { json: true }, invalidIo), 1);
  assert.ok(
    reportOf(invalidIo).checks.some(
      (check) => check.id === 'harness-manifest' && check.message.includes('Invalid JSON'),
    ),
  );

  writeFileSync(
    join(harnessRoot, 'manifest.json'),
    JSON.stringify({
      harnessVersion: '0.0.1',
      schemaVersion: 3,
      memorySchemaVersion: 1,
      node: '>=18',
    }),
  );
  const incompatibleIo = capturedIo();
  assert.equal(validate(runtime, { json: true }, incompatibleIo), 1);
  const incompatible = reportOf(incompatibleIo).checks.find(
    (check) => check.id === 'harness-manifest',
  );
  assert.equal(incompatible?.status, 'failed');
  assert.match(incompatible?.message ?? '', /schema 3/);
});

test('validate checks the bundled CLI entry shape, size and readability', () => {
  const root = tempRoot();
  const missing = harnessRuntime(root, { distributionRoot: join(root, 'no-dist') });
  const missingIo = capturedIo();
  assert.equal(validate(missing, { json: true }, missingIo), 1);
  assert.ok(
    reportOf(missingIo).checks.some(
      (check) => check.id === 'cli-entry' && check.message.includes('Missing bundled CLI entry'),
    ),
  );

  const distributionRoot = join(root, 'dist-root');
  mkdirSync(join(distributionRoot, 'dist', 'krx.mjs'), { recursive: true });
  const directory = harnessRuntime(root, { distributionRoot });
  const directoryIo = capturedIo();
  assert.equal(validate(directory, { json: true }, directoryIo), 1);
  assert.ok(
    reportOf(directoryIo).checks.some(
      (check) => check.id === 'cli-entry' && check.message.includes('not a regular file'),
    ),
  );

  rmSync(join(distributionRoot, 'dist', 'krx.mjs'), { recursive: true });
  writeFileSync(join(distributionRoot, 'dist', 'krx.mjs'), '');
  const empty = harnessRuntime(root, { distributionRoot });
  const emptyIo = capturedIo();
  assert.equal(validate(empty, { json: true }, emptyIo), 1);
  assert.ok(
    reportOf(emptyIo).checks.some(
      (check) => check.id === 'cli-entry-size' && check.status === 'failed',
    ),
  );
});

test('validate project checks git, memory and every task ledger schema', () => {
  const { project, runtime } = taskProjectFixture();
  initTask(
    runtime,
    { project, id: 'schema-ok', objective: 'Schema check', acceptance: ['Done'] },
    capturedIo(),
  );
  const ok = capturedIo();
  assert.equal(validate(runtime, { project, json: true }, ok), 0);
  const okReport = reportOf(ok);
  assert.ok(
    okReport.checks.some((check) => check.id === 'project-git' && check.status === 'passed'),
  );
  assert.ok(
    okReport.checks.some((check) => check.id === 'task-schema' && check.status === 'passed'),
  );

  const taskRoot = resolveTaskRoot(runtime, project);
  writeFileSync(taskPath(project, 'schema-ok', taskRoot), '{broken json');
  const broken = capturedIo();
  assert.equal(validate(runtime, { project, json: true }, broken), 1);
  assert.ok(
    reportOf(broken).checks.some(
      (check) => check.id === 'task-schema' && check.message.includes('Invalid task JSON'),
    ),
  );

  initTask(
    runtime,
    { project, id: 'schema-bad', objective: 'Schema check', acceptance: ['Done'] },
    capturedIo(),
  );
  const ledgerPath = taskPath(project, 'schema-bad', taskRoot);
  const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
  delete ledger.objective;
  writeFileSync(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`);
  const invalid = capturedIo();
  assert.equal(validate(runtime, { project, json: true }, invalid), 1);
  assert.ok(
    reportOf(invalid).checks.some(
      (check) => check.id === 'task-schema' && check.message.includes('Invalid task schema'),
    ),
  );

  // A non-git directory without memory still reports the git warning.
  const plain = join(tempRoot(), 'plain');
  mkdirSync(plain, { recursive: true });
  const plainIo = capturedIo();
  validate(runtime, { project: plain, json: true }, plainIo);
  assert.ok(
    reportOf(plainIo).checks.some(
      (check) => check.id === 'project-git' && check.status === 'warning',
    ),
  );
});

test('route renders matched, unmatched and secret-bearing queries', () => {
  const runtime = harnessRuntime(tempRoot());
  const matched = capturedIo();
  assert.equal(route(runtime, ['修复', 'bug'], { json: true }, matched), 0);
  const report = JSON.parse(matched.logs.join('\n')) as { status: string; routes: unknown[] };
  assert.equal(report.status, 'matched');
  assert.ok(report.routes.length > 0);

  const text = capturedIo();
  assert.equal(route(runtime, ['修复', 'bug'], {}, text), 0);
  assert.ok(text.logs.some((line) => line.includes('[')));

  const unmatched = capturedIo();
  assert.equal(route(runtime, ['zzz-no-such-route'], {}, unmatched), 2);
  assert.match(unmatched.logs.join('\n'), /No matching documentation routes/);

  const unmatchedJson = capturedIo();
  assert.equal(route(runtime, ['zzz-no-such-route'], { json: true }, unmatchedJson), 2);
  assert.equal(JSON.parse(unmatchedJson.logs.join('\n')).status, 'unmatched');

  assert.throws(() => route(runtime, ['AKIAIOSFODNN7EXAMPLE'], {}, capturedIo()), /secret/i);

  const explicit = capturedIo();
  assert.equal(route(runtime, ['继续'], { intent: 'change', json: true }, explicit), 0);
  const explicitReport = JSON.parse(explicit.logs.join('\n')) as {
    intent: { source: string; requested: string | null };
  };
  assert.equal(explicitReport.intent.source, 'explicit');
  assert.equal(explicitReport.intent.requested, 'change');
});
