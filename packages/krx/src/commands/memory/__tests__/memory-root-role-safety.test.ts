import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { memoryStorageInit } from '../memory-storage.js';

function fixture(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  mkdirSync(project);
  execFileSync('git', ['-C', project, 'init', '-q']);
  // Point the global memory home at the central store root: the store must
  // never be reinterpreted as global personal memory (or vice versa).
  const memoryHome = join(root, 'host', 'project-memory');
  return { project, memoryHome, runtime: { ...harnessRuntime(root), memoryHome } };
}

test('a missing global root cannot be initialized through the project memory role', () => {
  const { project, memoryHome, runtime } = fixture('harness-memory-role-missing-');

  assert.throws(
    () => memoryStorageInit(runtime, project, capturedIo()),
    /separate from global personal Memory|collides with global memory/i,
  );
  assert.equal(existsSync(memoryHome), false);
  assert.equal(existsSync(join(project, '.gitignore')), false);
  assert.equal(existsSync(join(project, '.ignore')), false);
});
