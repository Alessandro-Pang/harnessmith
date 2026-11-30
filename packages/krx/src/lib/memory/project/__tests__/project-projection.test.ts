import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { capturedIo, harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { runCli } from '../../../../cli.js';
import { initTask } from '../../../../commands/task/task.js';
import { resolveProjectMemoryContext } from '../project-memory-context.js';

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
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-projection-'));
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
  // The projection exposes only the managed Memory root; the independent Task
  // store stays beside it and is never projected into the checkout.
  expect(existsSync(join(target, 'working'))).toBe(false);
  expect(existsSync(join(target, '..', 'tasks', 'working', 'projection-task', 'task.json'))).toBe(
    true,
  );
});

test('relative project inputs create a canonical projection record', () => {
  const { runtime, projectRoot } = centralFixture();
  const relativeRoot = relative(process.cwd(), projectRoot);
  const created = command(runtime, [
    'project',
    'projection',
    'create',
    '--project',
    relativeRoot,
    '--yes',
    '--json',
  ]);
  expect(created).toMatchObject({ action: 'created', valid: true });
  expect(
    command(runtime, ['project', 'projection', 'status', '--project', projectRoot, '--json']),
  ).toMatchObject({ valid: true, hasRecord: true });
  expect(
    command(runtime, [
      'project',
      'projection',
      'status',
      '--project',
      join(projectRoot, '.'),
      '--json',
    ]),
  ).toMatchObject({ valid: true, hasRecord: true });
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
  unlinkSync(link);
  const other = join(root, 'other-target');
  mkdirSync(other, { recursive: true });
  symlinkSync(other, link, 'dir');
  expect(resolveProjectMemoryContext(runtime, projectRoot).resolution).toBe('conflict');
  expect(() => command(runtime, ['project', 'verify', projectRoot, '--json'])).toThrow(/conflict/i);
  expect(existsSync(String(created.targetPath))).toBe(true);
});

test('an occupied real directory is never a valid projection', () => {
  const { runtime, projectRoot } = centralFixture();
  const link = join(projectRoot, '.agent-docs');
  mkdirSync(link, { recursive: true });
  writeFileSync(join(link, 'core.md'), '# old content\n');
  expect(
    command(runtime, ['project', 'projection', 'status', '--project', projectRoot, '--json']),
  ).toMatchObject({ valid: false });
  expect(() =>
    command(runtime, [
      'project',
      'projection',
      'create',
      '--project',
      projectRoot,
      '--yes',
      '--json',
    ]),
  ).toThrow(/occupied/i);
  expect(() =>
    command(runtime, [
      'project',
      'projection',
      'remove',
      '--project',
      projectRoot,
      '--yes',
      '--json',
    ]),
  ).toThrow(/occupied/i);
  expect(lstatSync(link).isDirectory()).toBe(true);
  expect(readFileSync(join(link, 'core.md'), 'utf8')).toBe('# old content\n');
});
