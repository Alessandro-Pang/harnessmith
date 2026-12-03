import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, elementAt, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { storageFixture } from '../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../cli.js';
import { CliUsageError } from '../../../lib/memory/project/memory-scope.js';

/**
 * Real argv regression: an explicit positional `.` is the current project and
 * must never be silently reinterpreted as --global/--project. Commander leaves
 * an omitted optional positional undefined; only that omitted form may combine
 * with the scope flags. Conflicts fail closed as CLI_USAGE before any write.
 */
function tempRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function payloadPath(value: unknown): string {
  const dir = tempRoot('kyrbis-positional-scope-');
  const path = join(dir, 'payload.json');
  writeFileSync(path, JSON.stringify(value));
  return path;
}

const constraintText = '这个仓库以后所有变更都先跑定向测试';

function isUsageError(error: unknown): boolean {
  return error instanceof CliUsageError && error.code === 'CLI_USAGE' && error.exitCode === 2;
}

/** Every optional-scope command with its required options (besides scope). */
const optionalScopeCommands: Array<{ command: string; required: string[] }> = [
  { command: 'status', required: [] },
  { command: 'storage-init', required: [] },
  { command: 'recover', required: ['--operation', 'op_missing'] },
  { command: 'list', required: [] },
  { command: 'check', required: [] },
  { command: 'maintain', required: [] },
  { command: 'repair-plan', required: [] },
  { command: 'recover-list', required: [] },
];

test('an explicit . conflicts with --global on every optional-scope command', () => {
  const fixture = storageFixture();
  for (const { command, required } of optionalScopeCommands) {
    const argv = ['memory', command, '.', '--global', ...required];
    assert.throws(
      () => runCli(argv, { runtime: fixture.runtime, io: capturedIo() }),
      isUsageError,
      argv.join(' '),
    );
  }
  const captureArgv = [
    'memory',
    'capture',
    '.',
    '--global',
    '--payload-file',
    payloadPath({ events: [{ source: 'chat', text: constraintText }] }),
  ];
  assert.throws(
    () => runCli(captureArgv, { runtime: fixture.runtime, io: capturedIo() }),
    isUsageError,
    captureArgv.join(' '),
  );
});

test('an explicit . conflicts with --project on every optional-scope command', () => {
  const fixture = storageFixture();
  const other = join(fixture.root, 'other-checkout');
  mkdirSync(other, { recursive: true });
  for (const { command, required } of optionalScopeCommands) {
    const argv = ['memory', command, '.', '--project', other, ...required];
    assert.throws(
      () => runCli(argv, { runtime: fixture.runtime, io: capturedIo() }),
      isUsageError,
      argv.join(' '),
    );
  }
  const captureArgv = [
    'memory',
    'capture',
    '.',
    '--project',
    other,
    '--payload-file',
    payloadPath({ events: [{ source: 'chat', text: constraintText }] }),
  ];
  assert.throws(
    () => runCli(captureArgv, { runtime: fixture.runtime, io: capturedIo() }),
    isUsageError,
    captureArgv.join(' '),
  );
});

test('storage-init . --global fails closed without initializing the global root', () => {
  const root = tempRoot('kyrbis-init-dot-global-');
  const runtime = harnessRuntime(root);
  assert.throws(
    () =>
      runCli(['memory', 'storage-init', '.', '--global', '--json'], { runtime, io: capturedIo() }),
    isUsageError,
  );
  assert.equal(existsSync(join(runtime.memoryHome, 'metadata.sqlite')), false);
  // The omitted form keeps working on the same runtime.
  const io = capturedIo();
  assert.equal(runCli(['memory', 'storage-init', '--global', '--json'], { runtime, io }), 0);
  const result = JSON.parse(elementAt(io.logs, 0)) as { scope: string; root: string };
  assert.equal(result.scope, 'global');
  assert.equal(result.root, runtime.memoryHome);
});

test('storage-init . --project /other fails closed without touching either root', () => {
  const root = tempRoot('kyrbis-init-dot-project-');
  const central = join(root, 'central');
  const runtime = harnessRuntime(root, { projectMemoryStore: central });
  const other = join(root, 'other');
  mkdirSync(other, { recursive: true });
  assert.throws(
    () =>
      runCli(['memory', 'storage-init', '.', '--project', other, '--json'], {
        runtime,
        io: capturedIo(),
      }),
    isUsageError,
  );
  assert.equal(existsSync(central), false);
  assert.equal(existsSync(join(other, '.agent-docs')), false);
});

test('capture . --project /other fails closed without writing the other store', () => {
  const root = tempRoot('kyrbis-capture-dot-project-');
  const central = join(root, 'central');
  const runtime = harnessRuntime(root, { projectMemoryStore: central });
  const other = join(root, 'other');
  mkdirSync(other, { recursive: true });
  assert.throws(
    () =>
      runCli(
        [
          'memory',
          'capture',
          '.',
          '--project',
          other,
          '--payload-file',
          payloadPath({ events: [{ source: 'chat', text: constraintText }] }),
          '--json',
        ],
        { runtime, io: capturedIo() },
      ),
    isUsageError,
  );
  assert.equal(existsSync(central), false);
  assert.equal(existsSync(join(runtime.memoryHome, 'metadata.sqlite')), false);
});

test('an explicit . alone stays a legal current-project scope', () => {
  const fixture = storageFixture();
  // cwd is not bound in this fixture runtime: the report must be the real
  // unbound/conflict project state (exit 1), never a CLI_USAGE rejection of `.`
  // itself. Which non-bound resolution applies depends on whether cwd happens
  // to carry a checkout-local .agent-docs.
  const io = capturedIo();
  assert.equal(runCli(['memory', 'status', '.', '--json'], { runtime: fixture.runtime, io }), 1);
  const report = JSON.parse(elementAt(io.logs, 0)) as {
    scope: { kind: string; input: string; resolution: string };
    valid: boolean;
  };
  assert.equal(report.scope.kind, 'project');
  assert.equal(report.scope.input, '.');
  assert.ok(['unbound', 'conflict'].includes(report.scope.resolution));
  assert.equal(report.valid, false);
});
