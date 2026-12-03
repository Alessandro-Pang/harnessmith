import assert from 'node:assert/strict';
import { test } from 'vitest';
import { capturedIo } from '../../../../__tests__/helpers/harness.js';
import {
  globalStorageFixture,
  storageFixture,
} from '../../../../__tests__/helpers/memory-storage.js';
import { memoryStorageInit } from '../../../../commands/memory/memory-storage.js';
import { resolveStorageScope } from '../../storage/storage-transaction.js';
import { CliUsageError, parseMemoryScope } from '../memory-scope.js';
import { resolveProjectMemoryContext } from '../project-memory-context.js';

test('parseMemoryScope recognizes the named scopes global and shared', () => {
  assert.deepEqual(parseMemoryScope('global'), { kind: 'global' });
  assert.deepEqual(parseMemoryScope('shared'), { kind: 'shared' });
});

test('parseMemoryScope keeps positional path compatibility and defaults to the current project', () => {
  assert.deepEqual(parseMemoryScope('.'), { kind: 'project', path: '.' });
  assert.deepEqual(parseMemoryScope(undefined), { kind: 'project', path: '.' });
  assert.deepEqual(parseMemoryScope('/abs/checkout'), { kind: 'project', path: '/abs/checkout' });
  assert.deepEqual(parseMemoryScope('./relative'), { kind: 'project', path: './relative' });
});

test('the literal project scope is a CLI_USAGE error with a precise alternative command', () => {
  assert.throws(
    () => parseMemoryScope('project', {}, 'krx memory status'),
    (error: unknown) => {
      assert.ok(error instanceof CliUsageError);
      assert.equal(error.code, 'CLI_USAGE');
      assert.equal(error.exitCode, 2);
      assert.match(error.message, /krx memory status --project <path>/);
      assert.match(error.message, /krx memory status \./);
      return true;
    },
  );
});

test('parseMemoryScope supports --global and --project flags when the positional is omitted', () => {
  assert.deepEqual(parseMemoryScope(undefined, { global: true }), { kind: 'global' });
  assert.deepEqual(parseMemoryScope(undefined, { project: '/abs/checkout' }), {
    kind: 'project',
    path: '/abs/checkout',
  });
});

test('an explicit . is a positional scope and conflicts with --global/--project', () => {
  // Omission (undefined) and an explicit `.` are different inputs: the explicit
  // form must never be silently reinterpreted as the flagged root.
  assert.deepEqual(parseMemoryScope('.', {}), { kind: 'project', path: '.' });
  for (const options of [{ global: true }, { project: '/abs/checkout' }]) {
    assert.throws(
      () => parseMemoryScope('.', options, 'krx memory storage-init'),
      (error: unknown) => {
        assert.ok(error instanceof CliUsageError);
        assert.equal(error.code, 'CLI_USAGE');
        assert.equal(error.exitCode, 2);
        return true;
      },
    );
  }
  assert.throws(
    () => parseMemoryScope('.', { global: true, project: '/p' }),
    (error: unknown) => error instanceof CliUsageError && error.code === 'CLI_USAGE',
  );
});

test('parseMemoryScope rejects conflicting or ambiguous scope flags as CLI_USAGE', () => {
  assert.throws(
    () => parseMemoryScope('.', { global: true, project: '/p' }),
    (error: unknown) => error instanceof CliUsageError && error.code === 'CLI_USAGE',
  );
  assert.throws(
    () => parseMemoryScope('/abs/checkout', { global: true }),
    (error: unknown) => error instanceof CliUsageError && error.code === 'CLI_USAGE',
  );
  assert.throws(
    () => parseMemoryScope('/abs/checkout', { project: '/other' }),
    (error: unknown) => error instanceof CliUsageError && error.code === 'CLI_USAGE',
  );
  assert.throws(
    () => parseMemoryScope('.', { project: '' }),
    (error: unknown) => error instanceof CliUsageError && error.code === 'CLI_USAGE',
  );
});

test('resolveProjectMemoryContext routes shared to the global personal root and rejects literal project', () => {
  const { runtime } = globalStorageFixture();
  const shared = resolveProjectMemoryContext(runtime, 'shared');
  assert.equal(shared.rootKind, 'global-personal');
  assert.equal(shared.memoryRoot, runtime.memoryHome);
  assert.throws(
    () => resolveProjectMemoryContext(runtime, 'project'),
    (error: unknown) => error instanceof CliUsageError && error.code === 'CLI_USAGE',
  );
});

test('resolveStorageScope exposes shared as a global:shared namespace filter', () => {
  const { runtime } = globalStorageFixture();
  const global = resolveStorageScope(runtime, 'global');
  assert.equal(global.rootKind, 'global');
  assert.equal(global.namespace, 'global');
  assert.equal(global.scopeKind, 'global');
  const shared = resolveStorageScope(runtime, 'shared');
  assert.equal(shared.rootKind, 'global');
  assert.equal(shared.namespace, 'global:shared');
  assert.equal(shared.scopeKind, 'shared');
  assert.equal(shared.root, global.root);
  const flagged = resolveStorageScope(runtime, undefined, { global: true });
  assert.equal(flagged.scopeKind, 'global');
  assert.throws(
    () => resolveStorageScope(runtime, '.', { global: true }),
    (error: unknown) => error instanceof CliUsageError && error.code === 'CLI_USAGE',
  );
});

test('resolveStorageScope keeps bound project scopes and rejects the literal project', () => {
  const fixture = storageFixture();
  const scope = resolveStorageScope(fixture.runtime, fixture.projectRoot);
  assert.equal(scope.rootKind, 'project');
  assert.equal(scope.scopeKind, 'project');
  assert.equal(scope.namespace, fixture.namespace);
  assert.equal(scope.projectId, fixture.projectId);
  const flagged = resolveStorageScope(fixture.runtime, undefined, { project: fixture.projectRoot });
  assert.equal(flagged.projectId, fixture.projectId);
  assert.throws(
    () => resolveStorageScope(fixture.runtime, '.', { project: fixture.projectRoot }),
    (error: unknown) => error instanceof CliUsageError && error.code === 'CLI_USAGE',
  );
  assert.throws(
    () => resolveStorageScope(fixture.runtime, 'project'),
    (error: unknown) => error instanceof CliUsageError && error.code === 'CLI_USAGE',
  );
});

test('storage-init uses the unified scope parser and rejects literal project/shared', () => {
  const fixture = storageFixture();
  assert.throws(
    () => memoryStorageInit(fixture.runtime, 'project'),
    (error: unknown) => error instanceof CliUsageError && error.code === 'CLI_USAGE',
  );
  assert.throws(
    () => memoryStorageInit(fixture.runtime, 'shared'),
    (error: unknown) => error instanceof CliUsageError && error.code === 'CLI_USAGE',
  );
  const global = globalStorageFixture();
  const result = memoryStorageInit(global.runtime, undefined, capturedIo(), { global: true });
  assert.equal(result.scope, 'global');
  assert.equal(result.root, global.runtime.memoryHome);
  // An explicit `.` is the current project, never a silent alias for --global.
  assert.throws(
    () => memoryStorageInit(global.runtime, '.', capturedIo(), { global: true }),
    (error: unknown) => error instanceof CliUsageError && error.code === 'CLI_USAGE',
  );
});
