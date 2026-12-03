import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, elementAt, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { globalStorageFixture, storageFixture } from '../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../cli.js';
import { CliUsageError } from '../../../lib/memory/project/memory-scope.js';
import { initializeStorageRoot } from '../../../lib/memory/storage/storage-layout.js';
import { withStorageTransaction } from '../../../lib/memory/storage/storage-transaction.js';

/**
 * Unified --global / --project scope flags for the storage/lifecycle commands
 * (status, storage-init, recover, capture, shared-write). The flags must reach
 * the same parseMemoryScope/function options as the positional form; conflicts
 * and the literal `project` stay CLI_USAGE.
 */
function payloadPath(value: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'kyrbis-store-scope-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'payload.json');
  writeFileSync(path, JSON.stringify(value));
  return path;
}

const constraintText = '这个仓库以后所有变更都先跑定向测试';

function isUsageError(error: unknown): boolean {
  return error instanceof CliUsageError && error.code === 'CLI_USAGE';
}

test('status accepts --global and --project and keeps the positional form equivalent', () => {
  const fixture = storageFixture();
  initializeStorageRoot(fixture.globalRoot);
  const globalIo = capturedIo();
  assert.equal(
    runCli(['memory', 'status', '--global', '--json'], { runtime: fixture.runtime, io: globalIo }),
    0,
  );
  const globalReport = JSON.parse(elementAt(globalIo.logs, 0)) as {
    root: string;
    scope: { kind: string };
  };
  assert.equal(globalReport.scope.kind, 'global');
  assert.equal(globalReport.root, fixture.globalRoot);

  const flaggedIo = capturedIo();
  assert.equal(
    runCli(['memory', 'status', '--project', fixture.projectRoot, '--json'], {
      runtime: fixture.runtime,
      io: flaggedIo,
    }),
    0,
  );
  const flagged = JSON.parse(elementAt(flaggedIo.logs, 0)) as {
    root: string;
    scope: { kind: string; projectId: string };
  };
  assert.equal(flagged.scope.kind, 'project');
  assert.equal(flagged.root, fixture.memoryRoot);
  assert.equal(flagged.scope.projectId, fixture.projectId);

  const positionalIo = capturedIo();
  assert.equal(
    runCli(['memory', 'status', fixture.projectRoot, '--json'], {
      runtime: fixture.runtime,
      io: positionalIo,
    }),
    0,
  );
  const positional = JSON.parse(elementAt(positionalIo.logs, 0)) as { root: string };
  assert.equal(positional.root, flagged.root);
});

test('status rejects conflicting flags and the literal project as CLI_USAGE', () => {
  const fixture = storageFixture();
  for (const argv of [
    ['memory', 'status', '--global', '--project', fixture.projectRoot],
    ['memory', 'status', fixture.projectRoot, '--global'],
    ['memory', 'status', fixture.projectRoot, '--project', fixture.projectRoot],
    ['memory', 'status', '--project', ''],
    ['memory', 'status', 'project'],
  ]) {
    assert.throws(
      () => runCli(argv, { runtime: fixture.runtime, io: capturedIo() }),
      isUsageError,
      argv.join(' '),
    );
  }
});

test('storage-init accepts --global and --project and rejects misuse as CLI_USAGE', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-store-init-scope-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root, { projectMemoryStore: join(root, 'central') });
  const globalIo = capturedIo();
  assert.equal(
    runCli(['memory', 'storage-init', '--global', '--json'], { runtime, io: globalIo }),
    0,
  );
  const globalResult = JSON.parse(elementAt(globalIo.logs, 0)) as {
    scope: string;
    root: string;
    action: string;
  };
  assert.equal(globalResult.scope, 'global');
  assert.equal(globalResult.root, runtime.memoryHome);
  assert.equal(globalResult.action, 'initialized');

  const fixture = storageFixture();
  const checkout = join(fixture.root, 'checkout-b');
  mkdirSync(checkout, { recursive: true });
  const projectIo = capturedIo();
  assert.equal(
    runCli(['memory', 'storage-init', '--project', checkout, '--json'], {
      runtime: fixture.runtime,
      io: projectIo,
    }),
    0,
  );
  const projectResult = JSON.parse(elementAt(projectIo.logs, 0)) as {
    scope: string;
    projectId: string;
    action: string;
  };
  assert.equal(projectResult.scope, 'project');
  assert.equal(typeof projectResult.projectId, 'string');
  assert.equal(projectResult.action, 'initialized');

  for (const argv of [
    ['memory', 'storage-init', '--global', '--project', checkout],
    ['memory', 'storage-init', 'project'],
  ]) {
    assert.throws(
      () => runCli(argv, { runtime: fixture.runtime, io: capturedIo() }),
      isUsageError,
      argv.join(' '),
    );
  }
});

test('recover resolves --global and --project through the unified scope parser', () => {
  const global = globalStorageFixture();
  // The global root is initialized, so an unknown operation reaches the
  // recovery lookup and reports blocked instead of a scope failure.
  assert.throws(
    () =>
      runCli(['memory', 'recover', '--global', '--operation', 'op_missing', '--json'], {
        runtime: global.runtime,
        io: capturedIo(),
      }),
    /Memory recovery blocked/u,
  );

  const fixture = storageFixture();
  const unbound = join(fixture.root, 'unbound');
  mkdirSync(unbound, { recursive: true });
  // An unbound --project target must fail in scope resolution, proving the flag
  // reaches resolveStorageScope instead of being ignored.
  assert.throws(
    () =>
      runCli(['memory', 'recover', '--project', unbound, '--operation', 'op_missing', '--json'], {
        runtime: fixture.runtime,
        io: capturedIo(),
      }),
    /unbound/u,
  );
  assert.throws(
    () =>
      runCli(
        ['memory', 'recover', '--global', '--project', fixture.projectRoot, '--operation', 'op_x'],
        { runtime: fixture.runtime, io: capturedIo() },
      ),
    isUsageError,
  );
});

test('capture accepts --project and --global; failed candidates still exit non-zero', () => {
  const fixture = storageFixture();
  // A managed global root makes the --global arm reach the namespace gate
  // instead of the uninitialized-root proposal path.
  initializeStorageRoot(fixture.globalRoot);
  const projectIo = capturedIo();
  assert.equal(
    runCli(
      [
        'memory',
        'capture',
        '--project',
        fixture.projectRoot,
        '--payload-file',
        payloadPath({ events: [{ source: 'chat', text: constraintText }] }),
        '--json',
      ],
      { runtime: fixture.runtime, io: projectIo },
    ),
    0,
  );
  const projectResult = JSON.parse(elementAt(projectIo.logs, 0)) as {
    candidates: Array<{ outcome: string; reasonCode: string; memoryId?: string }>;
  };
  // Proposal-first: the automatic durable capture lands as a proposal in the
  // flagged project store; explicit activation is the separate typed step that
  // turns it into an active record.
  assert.equal(projectResult.candidates[0]?.outcome, 'proposed');
  assert.equal(projectResult.candidates[0]?.reasonCode, 'typed-proposal-recorded');
  const count = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db }) => (db.prepare('SELECT COUNT(*) AS n FROM memory_documents').get() as { n: number }).n,
  );
  assert.ok(count >= 1, 'the --project capture must land in the flagged project store');
  const proposedId = projectResult.candidates[0]?.memoryId;
  assert.ok(proposedId, 'the --project proposal must expose its stable memory id');
  const activateIo = capturedIo();
  assert.equal(
    runCli(['memory', 'activate', fixture.projectRoot, proposedId, '--json'], {
      runtime: fixture.runtime,
      io: activateIo,
    }),
    0,
  );
  const activated = JSON.parse(elementAt(activateIo.logs, 0)) as { status: string };
  assert.equal(activated.status, 'active');

  // A project-namespace candidate under --global is a namespace mismatch, not a
  // write: the flag really changes the resolved scope.
  const globalIo = capturedIo();
  assert.equal(
    runCli(
      [
        'memory',
        'capture',
        '--global',
        '--payload-file',
        payloadPath({ events: [{ source: 'chat', text: constraintText }] }),
        '--json',
      ],
      { runtime: fixture.runtime, io: globalIo },
    ),
    0,
  );
  const globalResult = JSON.parse(elementAt(globalIo.logs, 0)) as {
    candidates: Array<{ outcome: string; reasonCode: string }>;
  };
  assert.equal(globalResult.candidates[0]?.outcome, 'skipped');
  assert.equal(globalResult.candidates[0]?.reasonCode, 'namespace-mismatch');

  const pem = ['-----BEGIN', 'DSA PRIVATE KEY-----'].join(' ');
  const secretIo = capturedIo();
  assert.equal(
    runCli(
      [
        'memory',
        'capture',
        '--project',
        fixture.projectRoot,
        '--payload-file',
        payloadPath({ events: [{ source: 'chat', text: `以后都用中文回答 ${pem}` }] }),
        '--json',
      ],
      { runtime: fixture.runtime, io: secretIo },
    ),
    1,
  );
  const secretResult = JSON.parse(elementAt(secretIo.logs, 0)) as {
    candidates: Array<{ reasonCode: string }>;
  };
  assert.equal(secretResult.candidates[0]?.reasonCode, 'secret-detected');

  for (const argv of [
    ['memory', 'capture', '--global', '--project', fixture.projectRoot],
    ['memory', 'capture', 'project'],
  ]) {
    assert.throws(
      () =>
        runCli(
          [
            ...argv,
            '--payload-file',
            payloadPath({ events: [{ source: 'chat', text: constraintText }] }),
          ],
          { runtime: fixture.runtime, io: capturedIo() },
        ),
      isUsageError,
      argv.join(' '),
    );
  }
});

test('shared-write accepts --global and rejects --project as CLI_USAGE', () => {
  const fixture = storageFixture();
  const payload = payloadPath({
    kind: 'finding',
    title: 'Bounded query lesson',
    conclusion: 'Every metadata query needs an explicit LIMIT.',
    rationale: 'Unbounded scans exhaust the startup budget.',
    application: 'Use boundedAll with a row cap.',
    evidence: ['Measured in the storage tests.'],
    sourceRefs: ['file:packages/krx/src/lib/memory/storage/storage-db.ts'],
    sourceProject: 'harnessmith',
  });
  const io = capturedIo();
  assert.equal(
    runCli(['memory', 'shared-write', '--global', '--payload-file', payload, '--json'], {
      runtime: fixture.runtime,
      io,
    }),
    0,
  );
  const result = JSON.parse(elementAt(io.logs, 0)) as { namespace: string };
  assert.equal(result.namespace, 'global:shared');

  for (const flags of [
    ['--project', fixture.projectRoot],
    ['--global', '--project', fixture.projectRoot],
  ]) {
    assert.throws(
      () =>
        runCli(['memory', 'shared-write', ...flags, '--payload-file', payload], {
          runtime: fixture.runtime,
          io: capturedIo(),
        }),
      isUsageError,
      flags.join(' '),
    );
  }
});

test('store command help lists the unified scope flags', () => {
  const fixture = storageFixture();
  for (const command of ['status', 'storage-init', 'recover', 'capture', 'shared-write']) {
    const io = capturedIo();
    runCli(['memory', command, '--help'], { runtime: fixture.runtime, io });
    const help = io.logs.join('\n');
    assert.match(help, /--global/u, `${command} help must document --global`);
    assert.match(help, /--project <path>/u, `${command} help must document --project <path>`);
  }
});
