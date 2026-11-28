import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { initProject } from '../commands/init.js';
import {
  contextProjectRoot,
  memoryRootKindForContext,
} from '../lib/memory/core/memory-root-kind.js';
import { resolveProjectMemoryContext } from '../lib/memory/project/project-memory-context.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harness-memory-root-kind-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  const runtime = harnessRuntime(root);
  return { root, project, runtime };
}

test('root kinds map exhaustively onto validation roles without a legacy member', () => {
  const { project, runtime } = fixture();
  const global = resolveProjectMemoryContext(runtime, 'global');
  assert.equal(global.rootKind, 'global-personal');
  assert.equal(global.resolution, 'unbound');
  assert.equal(memoryRootKindForContext(global), 'global');
  assert.throws(() => contextProjectRoot(global), /no project root/i);

  const unbound = resolveProjectMemoryContext(runtime, project);
  assert.equal(unbound.rootKind, 'central-project');
  assert.equal(unbound.resolution, 'unbound');
  assert.equal(memoryRootKindForContext(unbound), 'project');
  assert.equal(contextProjectRoot(unbound), project);

  initProject(runtime, project, capturedIo());
  const bound = resolveProjectMemoryContext(runtime, project);
  assert.equal(bound.rootKind, 'central-project');
  assert.equal(bound.resolution, 'bound');
  assert.equal(memoryRootKindForContext(bound), 'project');
  assert.equal(contextProjectRoot(bound), project);
  assert.notEqual(bound.memoryRoot, join(project, '.agent-docs'));
});
