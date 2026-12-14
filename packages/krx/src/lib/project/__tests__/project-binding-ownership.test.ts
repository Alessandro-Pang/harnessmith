import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { harnessRuntime } from '../../../__tests__/helpers/harness.js';
import {
  ensureProjectBindingWithOwnership,
  readProjectBinding,
} from '../../memory/project/project-binding.js';
import { ensureCentralProjectContext } from '../project-central-context.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'krx-binding-ownership-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  return { runtime, projectRoot };
}

test('binding ownership is decided inside the registry lock', () => {
  const { runtime, projectRoot } = fixture();
  const options = { stateRoot: runtime.stateRoot, projectRoot, remoteUrls: [] };

  const first = ensureProjectBindingWithOwnership(options);
  assert.equal(first.created, true);

  const second = ensureProjectBindingWithOwnership(options);
  assert.equal(second.created, false);
  assert.deepEqual(second.binding, first.binding);
});

test('a rollback never removes a binding another call created', () => {
  const { runtime, projectRoot } = fixture();

  const owner = ensureCentralProjectContext(runtime, projectRoot);
  const follower = ensureCentralProjectContext(runtime, projectRoot);

  follower.rollback();
  assert.ok(
    readProjectBinding(runtime.stateRoot, projectRoot),
    'a follower rollback must not remove a binding it did not create',
  );

  owner.rollback();
  assert.ok(
    !readProjectBinding(runtime.stateRoot, projectRoot),
    'the creating call still rolls back its own binding',
  );
});
