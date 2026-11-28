import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { resolveProjectMemoryContext } from '../lib/memory/project/project-memory-context.js';
import { bindingPath, readProjectBinding } from '../lib/memory/project/project-registry-files.js';
import {
  initializeProjectMemory,
  withProjectMemoryTransaction,
} from '../lib/project/project-memory.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-memory-context-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  return { root, runtime, projectRoot };
}

test('global resolution is unbound personal memory, never legacy', () => {
  const { runtime } = fixture();
  expect(resolveProjectMemoryContext(runtime, 'global')).toMatchObject({
    rootKind: 'global-personal',
    projectRoot: null,
    memoryRoot: runtime.memoryHome,
    resolution: 'unbound',
  });
});

test('an unbound checkout reports the prospective projection path without reading it', () => {
  const { runtime, projectRoot } = fixture();
  expect(resolveProjectMemoryContext(runtime, projectRoot)).toMatchObject({
    rootKind: 'central-project',
    projectRoot,
    projectId: null,
    memoryRoot: join(projectRoot, '.agent-docs'),
    resolution: 'unbound',
  });
  expect(resolveMemoryRoot(runtime, projectRoot)).toBe(join(projectRoot, '.agent-docs'));
});

test('init binds the checkout to the central store and transactions expose that context', () => {
  const { runtime, projectRoot } = fixture();
  initializeProjectMemory(runtime, projectRoot);
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  expect(binding).toBeDefined();
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  expect(context).toMatchObject({
    rootKind: 'central-project',
    projectId: binding?.projectId,
    workspaceId: binding?.workspaceId,
    resolution: 'bound',
  });
  expect(context.memoryRoot).not.toBe(join(projectRoot, '.agent-docs'));
  withProjectMemoryTransaction(runtime, projectRoot, ({ memoryRoot, context: inner }) => {
    expect(memoryRoot).toBe(context.memoryRoot);
    expect(inner).toMatchObject({ rootKind: 'central-project', resolution: 'bound', memoryRoot });
  });
});

test('relative project inputs canonicalize to the same context', () => {
  const { runtime, projectRoot } = fixture();
  initializeProjectMemory(runtime, projectRoot);
  const absolute = resolveProjectMemoryContext(runtime, projectRoot);
  const relative = resolveProjectMemoryContext(runtime, join(projectRoot, '.'));
  expect(relative).toEqual(absolute);
});

test('a central binding with an unavailable store conflicts instead of falling back', () => {
  const { root, runtime, projectRoot } = fixture();
  initializeProjectMemory(runtime, projectRoot);
  const storeRoot = join(root, 'central-store');
  const centralRuntime = harnessRuntime(root, { projectMemoryStore: storeRoot });
  const context = resolveProjectMemoryContext(centralRuntime, projectRoot);
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  expect(context).toMatchObject({
    rootKind: 'central-project',
    memoryRoot: join(storeRoot, 'projects', String(binding?.projectId), 'agent-docs'),
    resolution: 'conflict',
  });
  expect(() => initializeProjectMemory(centralRuntime, projectRoot)).toThrow(/conflict/i);
});

test('an occupied real directory is a conflict and is never initialized over', () => {
  const { runtime, projectRoot } = fixture();
  const occupied = join(projectRoot, '.agent-docs');
  mkdirSync(occupied, { recursive: true });
  writeFileSync(join(occupied, 'core.md'), '# old content\n');
  expect(resolveProjectMemoryContext(runtime, projectRoot).resolution).toBe('conflict');
  expect(() => initializeProjectMemory(runtime, projectRoot)).toThrow(/occupied/i);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)).toBeUndefined();
});

test('an old binding record fails closed with no legacy fallback', () => {
  const { runtime, projectRoot } = fixture();
  initializeProjectMemory(runtime, projectRoot);
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Expected a binding');
  writeFileSync(
    bindingPath(runtime.stateRoot, projectRoot),
    `${JSON.stringify({ ...binding, schemaVersion: 1, memoryLayout: 'central' }, null, 2)}\n`,
  );
  expect(() => resolveProjectMemoryContext(runtime, projectRoot)).toThrow(
    /invalid project binding/i,
  );
});
