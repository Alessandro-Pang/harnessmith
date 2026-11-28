import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { runCli } from '../cli.js';
import { initTask } from '../commands/task/task.js';
import { resolveProjectMemoryContext } from '../lib/memory/project/project-memory-context.js';
import { bindingPath, readProjectBinding } from '../lib/memory/project/project-registry-files.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-central-store-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  return { root, runtime, projectRoot };
}

function command(runtime: ReturnType<typeof harnessRuntime>, args: string[]) {
  const io = capturedIo();
  const code = runCli(args, { runtime, io });
  if (code !== 0) throw new Error(io.errors.join('\n') || `Command failed: ${args.join(' ')}`);
  return JSON.parse(io.logs.join('\n')) as Record<string, unknown>;
}

test('project store init is idempotent and writes a valid manifest', () => {
  const { runtime } = fixture();
  const first = command(runtime, ['project', 'store', 'init', '--json']);
  expect(first).toMatchObject({ action: 'initialized', storeId: expect.any(String) });
  const second = command(runtime, ['project', 'store', 'init', '--json']);
  expect(second).toMatchObject({ action: 'unchanged', storeId: first.storeId });
  const manifest = JSON.parse(
    readFileSync(join(String(first.storeRoot), '.harnessmith-store.json'), 'utf8'),
  ) as { schemaVersion: number; storeId: string };
  expect(manifest).toMatchObject({ schemaVersion: 1, storeId: first.storeId });
});

test('fresh init creates binding, store, record, and central Memory without ignore files', () => {
  const { runtime, projectRoot } = fixture();
  const initialization = initializeProjectMemory(runtime, projectRoot);
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  expect(context).toMatchObject({ rootKind: 'central-project', resolution: 'bound' });
  expect(initialization.memoryRoot).toBe(context.memoryRoot);
  expect(context.memoryRoot).not.toBe(join(projectRoot, '.agent-docs'));
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  expect(binding).toMatchObject({ schemaVersion: 2, projectId: context.projectId });
  expect(binding).not.toHaveProperty('memoryLayout');
  expect(existsSync(join(context.memoryRoot, 'README.md'))).toBe(true);
  expect(existsSync(join(context.memoryRoot, 'core.md'))).toBe(true);
  expect(existsSync(join(context.memoryRoot, '.gitignore'))).toBe(false);
  expect(existsSync(join(context.memoryRoot, '.ignore'))).toBe(false);
  expect(existsSync(join(projectRoot, '.gitignore'))).toBe(false);
  expect(existsSync(join(projectRoot, '.ignore'))).toBe(false);
  const record = JSON.parse(
    readFileSync(join(context.memoryRoot, '..', 'project.json'), 'utf8'),
  ) as { projectId: string };
  expect(record.projectId).toBe(binding?.projectId);
  expect(command(runtime, ['project', 'verify', projectRoot, '--json'])).toMatchObject({
    valid: true,
    rootKind: 'central-project',
  });
  // Re-initialization is idempotent and never overwrites central content.
  const corePath = join(context.memoryRoot, 'core.md');
  const coreBefore = readFileSync(corePath, 'utf8');
  const again = initializeProjectMemory(runtime, projectRoot);
  expect(again.created).toEqual([]);
  expect(readFileSync(corePath, 'utf8')).toBe(coreBefore);
});

test('init rejects an occupied .agent-docs directory with zero side effects', () => {
  const { runtime, projectRoot } = fixture();
  const occupied = join(projectRoot, '.agent-docs');
  mkdirSync(occupied, { recursive: true });
  writeFileSync(join(occupied, 'core.md'), '# old content\n');
  expect(() => initializeProjectMemory(runtime, projectRoot)).toThrow(/occupied/i);
  expect(readFileSync(join(occupied, 'core.md'), 'utf8')).toBe('# old content\n');
  expect(readProjectBinding(runtime.stateRoot, projectRoot)).toBeUndefined();
  expect(existsSync(join(runtime.harnessHome, 'project-memory'))).toBe(false);
  expect(resolveProjectMemoryContext(runtime, projectRoot).resolution).toBe('conflict');
});

test('an old schemaVersion 1 binding fails closed instead of falling back', () => {
  const { runtime, projectRoot } = fixture();
  initializeProjectMemory(runtime, projectRoot);
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Expected a binding');
  writeFileSync(
    bindingPath(runtime.stateRoot, projectRoot),
    `${JSON.stringify({ ...binding, schemaVersion: 1, memoryLayout: 'legacy' }, null, 2)}\n`,
  );
  expect(() => resolveProjectMemoryContext(runtime, projectRoot)).toThrow(
    /invalid project binding/i,
  );
  expect(() => initializeProjectMemory(runtime, projectRoot)).toThrow(/invalid project binding/i);
});

test('task init writes the ledger into the central store, not the checkout', () => {
  const { runtime, projectRoot } = fixture();
  initTask(runtime, {
    project: projectRoot,
    id: 'central-task',
    objective: 'Validate central task storage',
    acceptance: ['Ledger lives in the central store'],
    nextAction: 'Verify the central root',
  });
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  expect(context.resolution).toBe('bound');
  expect(existsSync(join(context.memoryRoot, 'working', 'central-task', 'task.json'))).toBe(true);
  expect(existsSync(join(projectRoot, '.agent-docs'))).toBe(false);
});
