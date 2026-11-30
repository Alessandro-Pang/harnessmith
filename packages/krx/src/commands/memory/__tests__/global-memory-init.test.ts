import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { onTestFinished, test } from 'vitest';
import { assertMode, capturedIo, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import {
  initializeGlobalMemory,
  withGlobalMemoryTransaction,
} from '../../../lib/memory/lifecycle/global-memory.js';
import { storageDbPath } from '../../../lib/memory/storage/storage-db.js';
import { StorageFailureError } from '../../../lib/memory/storage/storage-errors.js';
import { detectStorageLayout } from '../../../lib/memory/storage/storage-layout.js';
import { initGlobal } from '../../init.js';

function fixture(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return { root, runtime: harnessRuntime(root) };
}

test('global clean install creates the managed schema 2 layout, never the Markdown trio', () => {
  const { runtime } = fixture('harness-global-init-');
  const initialization = initializeGlobalMemory(runtime);
  assert.equal(initialization.action, 'initialized');
  assert.deepEqual(initialization.created, [
    storageDbPath(runtime.memoryHome),
    join(runtime.memoryHome, 'content'),
    join(runtime.memoryHome, 'staging'),
    join(runtime.memoryHome, 'recovery'),
  ]);
  assert.equal(detectStorageLayout(runtime.memoryHome), 'managed');
  for (const name of ['README.md', 'core.md', 'profile.md']) {
    assert.equal(existsSync(join(runtime.memoryHome, name)), false);
  }
  assertMode(runtime.memoryHome, 0o700);
  assertMode(storageDbPath(runtime.memoryHome), 0o600);

  const again = initializeGlobalMemory(runtime);
  assert.equal(again.action, 'unchanged');
  assert.deepEqual(again.created, []);
});

test('initGlobal reports created paths once and stays idempotent', () => {
  const { runtime } = fixture('harness-global-init-cli-');
  const first = capturedIo();
  initGlobal(runtime, first);
  assert.match(first.logs[0] ?? '', /Initialized global memory/);
  assert.ok(first.logs.some((line) => line.includes('metadata.sqlite')));
  const second = capturedIo();
  initGlobal(runtime, second);
  assert.deepEqual(second.logs, [`Global memory already initialized: ${runtime.memoryHome}`]);
});

test('global memory rejects a non-directory root before taking its lock', () => {
  const { runtime } = fixture('harness-global-root-file-');
  writeFileSync(runtime.memoryHome, 'not a directory\n');
  assert.throws(() => initializeGlobalMemory(runtime), /root must be a directory/i);
});

test('a legacy global root fails closed with zero writes, conversion or deletion', () => {
  const { runtime } = fixture('harness-global-legacy-');
  mkdirSync(runtime.memoryHome, { recursive: true });
  const legacy = {
    'README.md': '# legacy readme\n',
    'core.md': '# legacy core\n',
    'profile.md': '# legacy profile\n',
  };
  for (const [name, content] of Object.entries(legacy)) {
    writeFileSync(join(runtime.memoryHome, name), content);
  }
  assert.throws(
    () => initializeGlobalMemory(runtime),
    (error: unknown) => {
      assert.ok(error instanceof UnsupportedSchemaError);
      const payload = error.payload();
      assert.equal(payload.reasonCode, 'unsupported-schema');
      assert.equal(payload.expectedVersion, 2);
      assert.ok(payload.nextAction.length > 0);
      return true;
    },
  );
  assert.deepEqual(readdirSync(runtime.memoryHome).sort(), ['README.md', 'core.md', 'profile.md']);
  for (const [name, content] of Object.entries(legacy)) {
    assert.equal(readFileSync(join(runtime.memoryHome, name), 'utf8'), content);
  }
});

test('an occupied global root is rejected without takeover', () => {
  const { runtime } = fixture('harness-global-occupied-');
  mkdirSync(runtime.memoryHome, { recursive: true });
  writeFileSync(join(runtime.memoryHome, 'notes.txt'), 'user data');
  assert.throws(
    () => initializeGlobalMemory(runtime),
    (error: unknown) => error instanceof StorageFailureError && error.code === 'layout-occupied',
  );
  assert.deepEqual(readdirSync(runtime.memoryHome), ['notes.txt']);
});

test('withGlobalMemoryTransaction runs the operation under the root lock and propagates failure', () => {
  const { runtime } = fixture('harness-global-transaction-');
  const observed = withGlobalMemoryTransaction(runtime, (initialization) => {
    assert.equal(initialization.action, 'initialized');
    assert.equal(detectStorageLayout(runtime.memoryHome), 'managed');
    return 'done';
  });
  assert.equal(observed, 'done');
  assert.throws(
    () =>
      withGlobalMemoryTransaction(runtime, () => {
        throw new Error('operation failed');
      }),
    /operation failed/i,
  );
  // The durable managed layout survives an operation failure; it is owned by
  // the storage initialization contract, not by a Markdown rollback.
  assert.equal(detectStorageLayout(runtime.memoryHome), 'managed');
});
