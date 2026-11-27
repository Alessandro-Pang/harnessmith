import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { runCli } from '../cli.js';
import { checkpointTask, closeTask, initTask } from '../commands/task/task.js';
import { verifyAcceptance } from '../commands/task/task-verification.js';
import { resolveProjectMemoryContext } from '../lib/memory/project-memory-context.js';
import { readProjectBinding } from '../lib/memory/project-registry-files.js';
import { applyProjectMove } from '../lib/project/project-move.js';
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

test('legacy project move rebases Tasks and invalidates old acceptance evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-project-move-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-checkout');
  const newRoot = join(root, 'new-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  initTask(runtime, {
    project: oldRoot,
    id: 'move-task',
    objective: 'Move without keeping stale acceptance',
    acceptance: ['Verify in the new workspace'],
    nextAction: 'Reverify after move',
  });
  writeFileSync(join(oldRoot, 'proof.txt'), 'proof\n');
  verifyAcceptance(
    {
      project: oldRoot,
      id: 'move-task',
      criterion: 'criterion-1',
      type: 'file',
      file: 'proof.txt',
    },
    capturedIo(),
  );

  const from = relative(process.cwd(), oldRoot);
  const to = relative(process.cwd(), newRoot);
  const proposal = command(runtime, ['project', 'move', '--from', from, '--to', to, '--json']);
  expect(typeof proposal.proposalId).toBe('string');
  command(runtime, [
    'project',
    'move',
    '--from',
    from,
    '--to',
    to,
    '--proposal',
    String(proposal.proposalId),
    '--yes',
    '--json',
  ]);

  expect(existsSync(join(oldRoot, '.agent-docs'))).toBe(false);
  expect(existsSync(join(newRoot, '.agent-docs'))).toBe(true);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeDefined();
  const task = JSON.parse(
    readFileSync(join(newRoot, '.agent-docs', 'working', 'move-task', 'task.json'), 'utf8'),
  ) as {
    projectRoot: string;
    acceptance: Array<{ status: string; evidence: Array<{ cwd?: string }> }>;
  };
  expect(task.projectRoot).toBe(newRoot);
  expect(task.acceptance[0]?.status).toBe('inconclusive');
  expect(task.acceptance[0]?.evidence[0]?.cwd).toBe(oldRoot);
  expect(() => closeTask({ project: newRoot, id: 'move-task', summary: 'Must fail' })).toThrow(
    /stale|not passed|evidence/i,
  );
});

test('central project move keeps the store root and only changes checkout binding and Task identity', () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-central-move-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-central-checkout');
  const newRoot = join(root, 'new-central-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  initTask(runtime, {
    project: oldRoot,
    id: 'central-move-task',
    objective: 'Move a central checkout',
    acceptance: ['Reverify without moving the store'],
    nextAction: 'Reverify after move',
  });
  command(runtime, ['project', 'store', 'init', '--json']);
  const migration = command(runtime, ['project', 'migrate', oldRoot, '--json']);
  command(runtime, [
    'project',
    'migrate',
    oldRoot,
    '--proposal',
    String(migration.proposalId),
    '--yes',
    '--json',
  ]);
  const centralRoot = resolveProjectMemoryContext(runtime, oldRoot).memoryRoot;

  const proposal = command(runtime, [
    'project',
    'move',
    '--from',
    oldRoot,
    '--to',
    newRoot,
    '--json',
  ]);
  command(runtime, [
    'project',
    'move',
    '--from',
    oldRoot,
    '--to',
    newRoot,
    '--proposal',
    String(proposal.proposalId),
    '--yes',
    '--json',
  ]);

  expect(resolveProjectMemoryContext(runtime, newRoot)).toMatchObject({
    rootKind: 'central-project',
    memoryRoot: centralRoot,
    resolution: 'bound',
  });
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)?.memoryLayout).toBe('central');
  expect(existsSync(join(newRoot, '.agent-docs'))).toBe(false);
  expect(existsSync(join(oldRoot, '.agent-docs'))).toBe(true);
  const task = JSON.parse(
    readFileSync(join(centralRoot, 'working', 'central-move-task', 'task.json'), 'utf8'),
  ) as { projectRoot: string };
  expect(task.projectRoot).toBe(newRoot);
});

test('legacy move rejects a target inside the source Memory root without deleting either side', () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-move-containment-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-checkout');
  mkdirSync(oldRoot, { recursive: true });
  initTask(runtime, {
    project: oldRoot,
    id: 'containment-task',
    objective: 'Preserve source Memory',
    acceptance: ['Keep both copies'],
    nextAction: 'Reject containment',
  });
  const newRoot = join(oldRoot, '.agent-docs', 'nested-checkout');
  mkdirSync(newRoot, { recursive: true });
  const ledger = join(oldRoot, '.agent-docs', 'working', 'containment-task', 'task.json');
  const before = readFileSync(ledger, 'utf8');

  expect(() =>
    command(runtime, ['project', 'move', '--from', oldRoot, '--to', newRoot, '--json']),
  ).toThrow(/inside|containment|source Memory/i);
  expect(readFileSync(ledger, 'utf8')).toBe(before);
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
});

test('central move excludes stale Task read-modify-write during rebase', () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-central-move-lock-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const oldRoot = join(root, 'old-central-checkout');
  const newRoot = join(root, 'new-central-checkout');
  mkdirSync(oldRoot, { recursive: true });
  mkdirSync(newRoot, { recursive: true });
  initTask(runtime, {
    project: oldRoot,
    id: 'central-lock-task',
    objective: 'Prevent stale Task writes',
    acceptance: ['Keep one checkout identity'],
    nextAction: 'Verify lock order',
  });
  command(runtime, ['project', 'store', 'init', '--json']);
  const migration = command(runtime, ['project', 'migrate', oldRoot, '--json']);
  command(runtime, [
    'project',
    'migrate',
    oldRoot,
    '--proposal',
    String(migration.proposalId),
    '--yes',
    '--json',
  ]);
  const centralRoot = resolveProjectMemoryContext(runtime, oldRoot).memoryRoot;
  const proposal = command(runtime, [
    'project',
    'move',
    '--from',
    oldRoot,
    '--to',
    newRoot,
    '--json',
  ]);

  expect(() =>
    applyProjectMove(runtime, oldRoot, newRoot, String(proposal.proposalId), {
      beforeRebase: () => {
        checkpointTask(
          {
            project: oldRoot,
            id: 'central-lock-task',
            summary: 'Stale write must not complete',
            nextAction: 'Old checkout',
          },
          capturedIo(),
          runtime,
        );
      },
    }),
  ).toThrow(/lock|busy/i);
  const task = JSON.parse(
    readFileSync(join(centralRoot, 'working', 'central-lock-task', 'task.json'), 'utf8'),
  ) as { projectRoot: string };
  expect(task.projectRoot).toBe(oldRoot);
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
});
