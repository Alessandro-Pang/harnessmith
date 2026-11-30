import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { capturedIo, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { bindVerifier } from '../../../__tests__/helpers/task-project.js';
import { resolveTaskRoot } from '../../../__tests__/helpers/task-store.js';
import { runCli } from '../../../cli.js';
import { checkpointTask, closeTask, initTask } from '../../../commands/task/task.js';
import { verifyAcceptance } from '../../../commands/task/task-verification.js';
import { resolveProjectMemoryContext } from '../../memory/project/project-memory-context.js';
import { readProjectBinding } from '../../memory/project/project-registry-files.js';
import { applyProjectMove } from '../project-move.js';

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

test('central move rebases Tasks and invalidates old acceptance evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-project-move-'));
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
  bindVerifier(runtime, oldRoot, 'move-task', { kind: 'file', file: 'proof.txt' });
  verifyAcceptance(
    {
      project: oldRoot,
      id: 'move-task',
      criterion: 'criterion-1',
      type: 'file',
      file: 'proof.txt',
    },
    capturedIo(),
    runtime,
  );
  const centralRoot = resolveProjectMemoryContext(runtime, oldRoot).memoryRoot;
  const taskRoot = resolveTaskRoot(runtime, oldRoot);
  const oldWorkspaceId = readProjectBinding(runtime.stateRoot, oldRoot)?.workspaceId;

  const from = relative(process.cwd(), oldRoot);
  const to = relative(process.cwd(), newRoot);
  const proposal = command(runtime, ['project', 'move', '--from', from, '--to', to, '--json']);
  expect(typeof proposal.proposalId).toBe('string');
  expect(proposal).toMatchObject({ targetMemoryRoot: centralRoot, schemaVersion: 2 });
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
  expect(existsSync(join(newRoot, '.agent-docs'))).toBe(false);
  expect(readProjectBinding(runtime.stateRoot, oldRoot)).toBeUndefined();
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeDefined();
  expect(resolveProjectMemoryContext(runtime, newRoot).memoryRoot).toBe(centralRoot);
  const task = JSON.parse(
    readFileSync(join(taskRoot, 'working', 'move-task', 'task.json'), 'utf8'),
  ) as {
    projectRoot: string;
    workspaceId: string;
    acceptance: Array<{ status: string; evidence: Array<{ cwd?: string; workspaceId?: string }> }>;
  };
  expect(task.projectRoot).toBe(newRoot);
  expect(task.workspaceId).not.toBe(oldWorkspaceId);
  expect(task.workspaceId).toBe(readProjectBinding(runtime.stateRoot, newRoot)?.workspaceId);
  expect(task.acceptance[0]?.status).toBe('inconclusive');
  expect(task.acceptance[0]?.evidence[0]?.cwd).toBe(oldRoot);
  expect(task.acceptance[0]?.evidence[0]?.workspaceId).toBe(oldWorkspaceId);
  expect(() =>
    closeTask({ project: newRoot, id: 'move-task', summary: 'Must fail' }, capturedIo(), runtime),
  ).toThrow(/stale|not passed|evidence/i);
});

test('central move keeps the store root and only changes checkout binding and Task identity', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-central-move-'));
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
  const centralRoot = resolveProjectMemoryContext(runtime, oldRoot).memoryRoot;
  const taskRoot = resolveTaskRoot(runtime, oldRoot);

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
  expect(readProjectBinding(runtime.stateRoot, newRoot)?.schemaVersion).toBe(2);
  expect(existsSync(join(newRoot, '.agent-docs'))).toBe(false);
  expect(existsSync(join(oldRoot, '.agent-docs'))).toBe(false);
  const task = JSON.parse(
    readFileSync(join(taskRoot, 'working', 'central-move-task', 'task.json'), 'utf8'),
  ) as { projectRoot: string };
  expect(task.projectRoot).toBe(newRoot);
});

test('move rejects a target inside the central Memory root without deleting either side', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-move-containment-'));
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
  const centralRoot = resolveProjectMemoryContext(runtime, oldRoot).memoryRoot;
  const taskRoot = resolveTaskRoot(runtime, oldRoot);
  const newRoot = join(centralRoot, 'nested-checkout');
  mkdirSync(newRoot, { recursive: true });
  const ledger = join(taskRoot, 'working', 'containment-task', 'task.json');
  const before = readFileSync(ledger, 'utf8');

  expect(() =>
    command(runtime, ['project', 'move', '--from', oldRoot, '--to', newRoot, '--json']),
  ).toThrow(/overlap|inside|containment|source Memory/i);
  expect(readFileSync(ledger, 'utf8')).toBe(before);
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
});

test('central move excludes stale Task read-modify-write during rebase', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-central-move-lock-'));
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
  const taskRoot = resolveTaskRoot(runtime, oldRoot);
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
    readFileSync(join(taskRoot, 'working', 'central-lock-task', 'task.json'), 'utf8'),
  ) as { projectRoot: string };
  expect(task.projectRoot).toBe(oldRoot);
  expect(readProjectBinding(runtime.stateRoot, newRoot)).toBeUndefined();
});
