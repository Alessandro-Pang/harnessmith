import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { exportProjectBackup } from '../lib/backup/backup-export.js';
import { resolveMemoryRoot } from '../lib/memory/memory-path.js';
import { resolveProjectMemoryContext } from '../lib/memory/project-memory-context.js';
import { bindingPath, readProjectBinding } from '../lib/memory/project-registry-files.js';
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
  initializeProjectMemory(runtime, projectRoot);
  return { root, runtime, projectRoot };
}

test('global and legacy project resolution preserve existing roots', () => {
  const { runtime, projectRoot } = fixture();
  expect(resolveProjectMemoryContext(runtime, 'global')).toMatchObject({
    rootKind: 'global-personal',
    projectRoot: null,
    memoryRoot: runtime.memoryHome,
  });
  expect(resolveProjectMemoryContext(runtime, projectRoot)).toMatchObject({
    rootKind: 'legacy-project',
    projectRoot,
    projectId: null,
    memoryRoot: join(projectRoot, '.agent-docs'),
    resolution: 'legacy',
  });
  expect(resolveMemoryRoot(runtime, projectRoot)).toBe(join(projectRoot, '.agent-docs'));
});

test('an existing backup binding never implies central storage', () => {
  const { root, runtime, projectRoot } = fixture();
  exportProjectBackup({ runtime, projectRoot, output: join(root, 'bundle') });
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  expect(binding).toBeDefined();
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  expect(context).toMatchObject({
    rootKind: 'legacy-project',
    projectId: binding?.projectId,
    workspaceId: binding?.workspaceId,
    memoryRoot: join(projectRoot, '.agent-docs'),
    resolution: 'bound',
  });
});

test('project transactions expose the same context without changing legacy writes', () => {
  const { runtime, projectRoot } = fixture();
  withProjectMemoryTransaction(runtime, projectRoot, ({ memoryRoot, context }) => {
    expect(memoryRoot).toBe(join(projectRoot, '.agent-docs'));
    expect(context).toMatchObject({ rootKind: 'legacy-project', memoryRoot });
  });
});

test('a central binding with an unavailable store conflicts instead of falling back', () => {
  const { root, runtime, projectRoot } = fixture();
  exportProjectBackup({ runtime, projectRoot, output: join(root, 'bundle') });
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Expected backup binding');
  writeFileSync(
    bindingPath(runtime.stateRoot, projectRoot),
    `${JSON.stringify({ ...binding, memoryLayout: 'central' }, null, 2)}\n`,
  );
  const storeRoot = join(root, 'central-store');
  const centralRuntime = harnessRuntime(root, { projectMemoryStore: storeRoot });
  const context = resolveProjectMemoryContext(centralRuntime, projectRoot);
  expect(context).toMatchObject({
    rootKind: 'central-project',
    memoryRoot: join(storeRoot, 'projects', binding.projectId, 'agent-docs'),
    resolution: 'conflict',
  });
  expect(() => initializeProjectMemory(centralRuntime, projectRoot)).toThrow(/conflict/i);
  expect(readFileSync(join(projectRoot, '.agent-docs', 'core.md'), 'utf8')).toContain(
    '# Memory Core',
  );
});
