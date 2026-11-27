import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { runCli } from '../cli.js';
import { initTask } from '../commands/task/task.js';
import { resolveProjectMemoryContext } from '../lib/memory/project-memory-context.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function command(runtime: ReturnType<typeof harnessRuntime>, args: string[]) {
  const io = capturedIo();
  const code = runCli(args, { runtime, io });
  if (code !== 0) throw new Error(io.errors.join('\n') || `Command failed: ${args.join(' ')}`);
  return JSON.parse(io.logs.join('\n')) as Record<string, unknown>;
}

function centralFixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-projection-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  initTask(runtime, {
    project: projectRoot,
    id: 'projection-task',
    objective: 'Use a controlled projection',
    acceptance: ['Resolve only the recorded target'],
    nextAction: 'Verify projection identity',
  });
  command(runtime, ['project', 'store', 'init', '--json']);
  const migration = command(runtime, ['project', 'migrate', projectRoot, '--json']);
  command(runtime, [
    'project',
    'migrate',
    projectRoot,
    '--proposal',
    String(migration.proposalId),
    '--yes',
    '--json',
  ]);
  renameSync(join(projectRoot, '.agent-docs'), join(projectRoot, '.agent-docs.legacy-backup'));
  return { root, runtime, projectRoot };
}

test('projection create and remove affect only the recorded root link', () => {
  const { runtime, projectRoot } = centralFixture();
  const link = join(projectRoot, '.agent-docs');
  const created = command(runtime, [
    'project',
    'projection',
    'create',
    '--project',
    projectRoot,
    '--yes',
    '--json',
  ]);
  expect(created).toMatchObject({ action: 'created', valid: true });
  expect(lstatSync(link).isSymbolicLink()).toBe(true);
  expect(resolveProjectMemoryContext(runtime, projectRoot)).toMatchObject({
    rootKind: 'central-project',
    resolution: 'bound',
  });
  expect(command(runtime, ['project', 'status', '--project', projectRoot, '--json'])).toMatchObject(
    {
      rootKind: 'central-project',
      resolution: 'bound',
    },
  );
  expect(
    command(runtime, ['project', 'projection', 'status', '--project', projectRoot, '--json']),
  ).toMatchObject({ valid: true, hasRecord: true, targetPath: created.targetPath });

  command(runtime, [
    'project',
    'projection',
    'remove',
    '--project',
    projectRoot,
    '--yes',
    '--json',
  ]);
  expect(existsSync(link)).toBe(false);
  const target = String(created.targetPath);
  expect(existsSync(join(target, 'working', 'projection-task', 'task.json'))).toBe(true);
});

test('a retargeted projection is a conflict and is never followed', () => {
  const { root, runtime, projectRoot } = centralFixture();
  const link = join(projectRoot, '.agent-docs');
  const created = command(runtime, [
    'project',
    'projection',
    'create',
    '--project',
    projectRoot,
    '--yes',
    '--json',
  ]);
  rmSync(link);
  const other = join(root, 'other-target');
  mkdirSync(other, { recursive: true });
  symlinkSync(other, link, 'dir');
  expect(resolveProjectMemoryContext(runtime, projectRoot).resolution).toBe('conflict');
  expect(() => command(runtime, ['project', 'verify', projectRoot, '--json'])).toThrow(/conflict/i);
  expect(existsSync(String(created.targetPath))).toBe(true);
});
