import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { exportProjectBackup } from '../lib/backup/backup-export.js';
import { centralProjectMemoryRoot, initializeCentralStore } from '../lib/memory/central-store.js';
import { contextProjectRoot, memoryRootKindForContext } from '../lib/memory/memory-root-kind.js';
import {
  type ProjectMemoryContext,
  resolveProjectMemoryContext,
} from '../lib/memory/project-memory-context.js';
import { bindingPath, readProjectBinding } from '../lib/memory/project-registry-files.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-root-kind-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  initializeProjectMemory(runtime, projectRoot);
  return { root, runtime, projectRoot };
}

function contextWith(rootKind: ProjectMemoryContext['rootKind']): ProjectMemoryContext {
  return {
    rootKind,
    projectRoot: rootKind === 'global-personal' ? null : '/checkout',
    projectId: null,
    workspaceId: null,
    memoryRoot: rootKind === 'global-personal' ? '/memory' : '/checkout/.agent-docs',
    storeId: null,
    storeRoot: null,
    binding: null,
    resolution: 'legacy',
  };
}

test('root-kind mapping preserves global and project validation semantics', () => {
  expect(memoryRootKindForContext(contextWith('global-personal'))).toBe('global');
  expect(memoryRootKindForContext(contextWith('legacy-project'))).toBe('project');
});

test('central-project keeps project semantics so profile.md stays excluded', () => {
  // profile.md is only permitted when the validation root kind is not 'project';
  // mapping central stores to 'project' is what keeps the profile out of central.
  expect(memoryRootKindForContext(contextWith('central-project'))).toBe('project');
});

test('contextProjectRoot returns the checkout for project roots and rejects global', () => {
  expect(contextProjectRoot(contextWith('legacy-project'))).toBe('/checkout');
  expect(contextProjectRoot(contextWith('central-project'))).toBe('/checkout');
  expect(() => contextProjectRoot(contextWith('global-personal'))).toThrow(/project/i);
});

test('resolved legacy and global contexts map to the legacy validation kinds', () => {
  const { runtime, projectRoot } = fixture();
  expect(memoryRootKindForContext(resolveProjectMemoryContext(runtime, 'global'))).toBe('global');
  const project = resolveProjectMemoryContext(runtime, projectRoot);
  expect(memoryRootKindForContext(project)).toBe('project');
  expect(contextProjectRoot(project)).toBe(projectRoot);
});

test('an existing backup binding stays legacy and maps to project', () => {
  const { root, runtime, projectRoot } = fixture();
  exportProjectBackup({ runtime, projectRoot, output: join(root, 'bundle') });
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  expect(context.rootKind).toBe('legacy-project');
  expect(context.resolution).toBe('bound');
  expect(memoryRootKindForContext(context)).toBe('project');
  expect(contextProjectRoot(context)).toBe(projectRoot);
});

test('a bound central context maps to project and keeps the checkout as projectRoot', () => {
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
  initializeCentralStore(centralRuntime);
  const memoryRoot = centralProjectMemoryRoot(centralRuntime, binding.projectId);
  mkdirSync(memoryRoot, { recursive: true });
  writeFileSync(
    join(storeRoot, 'projects', binding.projectId, 'project.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        projectId: binding.projectId,
        displayName: 'checkout',
        remoteAliases: [],
      },
      null,
      2,
    )}\n`,
  );
  const context = resolveProjectMemoryContext(centralRuntime, projectRoot);
  expect(context.rootKind).toBe('central-project');
  expect(context.resolution).toBe('bound');
  expect(memoryRootKindForContext(context)).toBe('project');
  expect(contextProjectRoot(context)).toBe(projectRoot);
});
