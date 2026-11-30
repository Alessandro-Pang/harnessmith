import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { initGlobal } from '../../../../commands/init.js';
import { withUserDataCoordinationLocks } from '../../../filesystem/locking/user-data-lock.js';
import { writeValidated } from '../memory-write.js';

function temporaryRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('validated memory writes reject a symlinked destination before touching its target', () => {
  const root = temporaryRoot('harness-memory-write-symlink-');
  const memoryRoot = join(root, 'memory');
  const outside = join(root, 'outside.md');
  const destination = join(memoryRoot, 'profile.md');
  mkdirSync(memoryRoot, { recursive: true });
  writeFileSync(outside, 'outside content\n');
  symlinkSync(outside, destination, 'file');

  assert.throws(
    () =>
      writeValidated(
        memoryRoot,
        [{ path: destination, content: 'unexpected replacement\n' }],
        capturedIo(),
      ),
    /symbolic link/i,
  );
  assert.equal(readFileSync(outside, 'utf8'), 'outside content\n');
});

test('validated memory writes preflight every entry and reject a symlinked parent directory', () => {
  const root = temporaryRoot('harness-memory-write-parent-symlink-');
  const memoryRoot = join(root, 'memory');
  const outside = join(root, 'outside');
  const safe = join(memoryRoot, 'core.md');
  mkdirSync(memoryRoot, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(safe, 'original core\n');
  symlinkSync(outside, join(memoryRoot, 'sessions'), 'dir');

  assert.throws(
    () =>
      writeValidated(
        memoryRoot,
        [
          { path: safe, content: 'must not be written\n' },
          { path: join(memoryRoot, 'sessions', 'escaped.md'), content: 'escaped\n' },
        ],
        capturedIo(),
      ),
    /symbolic link/i,
  );
  assert.equal(readFileSync(safe, 'utf8'), 'original core\n');
  assert.equal(existsSync(join(outside, 'escaped.md')), false);
});

test('contended global initialization does not leave an absent memory root behind', () => {
  const root = temporaryRoot('harness-global-init-contention-');
  const runtime = harnessRuntime(root);

  withUserDataCoordinationLocks([runtime.memoryHome], [], () => {
    assert.throws(() => initGlobal(runtime, capturedIo()), /being initialized by another process/i);
    assert.equal(existsSync(runtime.memoryHome), false);
  });
});

test('global initialization rejects a symlinked memory root before creating any files', () => {
  const root = temporaryRoot('harness-global-root-symlink-');
  const runtime = harnessRuntime(root);
  const outside = join(root, 'outside');
  mkdirSync(outside, { recursive: true });
  symlinkSync(outside, runtime.memoryHome, 'dir');

  assert.throws(() => initGlobal(runtime, capturedIo()), /symbolic link/i);
  assert.deepEqual(existsSync(join(outside, 'README.md')), false);
  assert.deepEqual(existsSync(join(outside, 'core.md')), false);
  assert.deepEqual(existsSync(join(outside, 'profile.md')), false);
});

test('validation rollback removes only empty directories created by the failed write', () => {
  const root = temporaryRoot('harness-memory-write-directory-rollback-');
  const runtime = harnessRuntime(root);
  initGlobal(runtime, capturedIo());
  const nested = join(runtime.memoryHome, 'sessions', '2000', '01', 'invalid.md');

  assert.throws(
    () =>
      writeValidated(runtime.memoryHome, [{ path: nested, content: 'invalid\n' }], capturedIo()),
    /memory check failed/i,
  );
  assert.equal(existsSync(join(runtime.memoryHome, 'sessions')), false);
});
