// Parameter-level fresh/resume session contract for the Codex Memory host turn
// runner; no real model calls. The shared pipeline fixes `sessionPlan` before any
// turn runs and the adapter must honor it (fresh clears, resume continues the exact
// thread id, cross-session stays fresh).

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { planMemoryScenarioSessions } from '../../../memory/catalog/memory-core-scenarios.js';

const THREAD = '01a11111-2222-7333-8444-555555555555';

async function host() {
  return import(
    // @ts-expect-error Plain ESM evaluator module.
    '../memory/codex-memory-host.mjs'
  );
}

function codexJsonl(threadId: string | null): string {
  return [
    ...(threadId ? [JSON.stringify({ type: 'thread.started', thread_id: threadId })] : []),
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'agent_message', text: 'fixture completion' },
    }),
    JSON.stringify({ type: 'turn.completed' }),
  ].join('\n');
}

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'codex-memory-sessions-'));
  const repo = join(root, 'repo');
  const recordDir = join(root, 'records');
  mkdirSync(repo, { recursive: true });
  mkdirSync(recordDir, { recursive: true });
  return {
    root,
    repo,
    memory: join(root, 'global-memory', 'memory'),
    recordDir,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

type Invocation = { args: string[]; prompt: string };

function fakeTransport(options: {
  invocations: Invocation[];
  threadForTurn?: (turn: number) => string | null;
}) {
  let turn = 0;
  return async (input: { invocation: { args: string[] }; prompt: string }) => {
    options.invocations.push({ args: input.invocation.args, prompt: input.prompt });
    const threadId = options.threadForTurn ? options.threadForTurn(turn) : THREAD;
    turn += 1;
    return { kind: 'completed', exitCode: 0, stdout: codexJsonl(threadId), stderr: '' };
  };
}

function baseInput(ws: ReturnType<typeof workspace>, prompts: string[]) {
  return {
    model: 'gpt-5.6-sol',
    repo: ws.repo,
    memory: ws.memory,
    env: {},
    scenarioSignal: new AbortController().signal,
    prompts,
    recordDir: ws.recordDir,
    maxOutputBytes: 1024,
  };
}

test.for([
  { scenarioId: 'duplicate-write', taskCount: 2 },
  { scenarioId: 'capture-duplicate-idempotent', taskCount: 2 },
  { scenarioId: 'repeated-observation', taskCount: 3 },
])(
  '$scenarioId honors the shared fresh→resume plan and continues the exact thread id',
  async ({ scenarioId, taskCount }) => {
    const { runMemoryHostTurns } = await host();
    const ws = workspace();
    try {
      const invocations: Invocation[] = [];
      const prompts = Array.from({ length: taskCount }, (_v, i) => `exact prompt ${i}`);
      const outputs = await runMemoryHostTurns({
        ...baseInput(ws, prompts),
        sessionPlan: planMemoryScenarioSessions(scenarioId, taskCount),
        runProcess: fakeTransport({ invocations }),
      });
      assert.equal(outputs.length, taskCount);
      assert.deepEqual(
        outputs.map((output: { sessionMode: string }) => output.sessionMode),
        Array.from({ length: taskCount }, (_v, i) => (i === 0 ? 'fresh' : 'resume')),
      );
      assert.ok(
        outputs.every(
          (output: { completion: { completed: boolean } | null; sessionError: string | null }) =>
            output.completion?.completed === true && output.sessionError === null,
        ),
      );
      // The first turn is a persistent fresh exec (no resume, no --ephemeral).
      assert.ok(invocations[0]?.args.includes('exec'));
      assert.ok(!invocations[0]?.args.includes('resume'));
      assert.ok(!invocations[0]?.args.includes('--ephemeral'));
      assert.ok(invocations[0]?.args.includes('--add-dir'));
      assert.equal(outputs[0]?.threadId, THREAD);
      // Every follow-up resumes the exact recorded thread id.
      for (let index = 1; index < taskCount; index += 1) {
        assert.ok(invocations[index]?.args.includes('resume'));
        assert.ok(invocations[index]?.args.includes(THREAD));
        assert.ok(!invocations[index]?.args.includes('--ephemeral'));
        assert.equal(outputs[index]?.threadId, THREAD);
      }
      assert.deepEqual(
        invocations.map((invocation) => invocation.prompt),
        prompts,
      );
      for (let index = 1; index <= taskCount; index += 1) {
        assert.ok(existsSync(join(ws.recordDir, `host-${index}.json`)));
      }
    } finally {
      ws.cleanup();
    }
  },
);

test('cross-session-recall keeps every turn fresh and ephemeral and clears the thread', async () => {
  const { runMemoryHostTurns } = await host();
  const ws = workspace();
  try {
    const invocations: Invocation[] = [];
    const outputs = await runMemoryHostTurns({
      ...baseInput(ws, ['first', 'second']),
      sessionPlan: planMemoryScenarioSessions('cross-session-recall', 2),
      runProcess: fakeTransport({ invocations }),
    });
    assert.equal(outputs.length, 2);
    assert.deepEqual(
      outputs.map((output: { sessionMode: string }) => output.sessionMode),
      ['fresh', 'fresh'],
    );
    for (const invocation of invocations) {
      assert.ok(invocation.args.includes('--ephemeral'));
      assert.ok(!invocation.args.includes('resume'));
    }
    assert.ok(
      outputs.every(
        (output: { threadId: string | null; completion: { completed: boolean } | null }) =>
          output.threadId === null && output.completion?.completed === true,
      ),
    );
  } finally {
    ws.cleanup();
  }
});

test('a single fresh turn stays ephemeral and records no thread', async () => {
  const { runMemoryHostTurns } = await host();
  const ws = workspace();
  try {
    const invocations: Invocation[] = [];
    const outputs = await runMemoryHostTurns({
      ...baseInput(ws, ['only prompt']),
      sessionPlan: planMemoryScenarioSessions('one-shot-request', 1),
      runProcess: fakeTransport({ invocations }),
    });
    assert.equal(outputs.length, 1);
    assert.ok(invocations[0]?.args.includes('--ephemeral'));
    assert.ok(!invocations[0]?.args.includes('resume'));
    assert.equal(outputs[0]?.threadId, null);
    assert.equal(outputs[0]?.completion?.completed, true);
  } finally {
    ws.cleanup();
  }
});

test('a drifting resumed thread id fails the turn closed and stops the loop', async () => {
  const { runMemoryHostTurns } = await host();
  const ws = workspace();
  try {
    const invocations: Invocation[] = [];
    const outputs = await runMemoryHostTurns({
      ...baseInput(ws, ['p1', 'p2', 'p3']),
      sessionPlan: planMemoryScenarioSessions('repeated-observation', 3),
      runProcess: fakeTransport({
        invocations,
        threadForTurn: (turn) => (turn === 1 ? 'drifted-thread-id' : THREAD),
      }),
    });
    assert.equal(outputs.length, 2, 'the mismatched resume turn must stop the loop');
    assert.equal(outputs[1]?.sessionError, 'session-id-mismatch');
    assert.equal(outputs[1]?.completion?.completed, false);
  } finally {
    ws.cleanup();
  }
});

test('a resume turn without a thread.started event fails closed', async () => {
  const { runMemoryHostTurns } = await host();
  const ws = workspace();
  try {
    const invocations: Invocation[] = [];
    const outputs = await runMemoryHostTurns({
      ...baseInput(ws, ['p1', 'p2']),
      sessionPlan: planMemoryScenarioSessions('duplicate-write', 2),
      runProcess: fakeTransport({
        invocations,
        threadForTurn: (turn) => (turn === 1 ? null : THREAD),
      }),
    });
    assert.equal(outputs.length, 2);
    assert.equal(outputs[1]?.sessionError, 'resume-thread-id-missing');
    assert.equal(outputs[1]?.completion?.completed, false);
  } finally {
    ws.cleanup();
  }
});

test('a persistent fresh turn without a thread.started event fails closed before any resume', async () => {
  const { runMemoryHostTurns } = await host();
  const ws = workspace();
  try {
    const invocations: Invocation[] = [];
    const outputs = await runMemoryHostTurns({
      ...baseInput(ws, ['p1', 'p2']),
      sessionPlan: planMemoryScenarioSessions('duplicate-write', 2),
      runProcess: fakeTransport({ invocations, threadForTurn: () => null }),
    });
    assert.equal(outputs.length, 1, 'a fresh turn that cannot record a thread must stop the loop');
    assert.equal(outputs[0]?.sessionError, 'fresh-thread-id-missing');
    assert.equal(outputs[0]?.completion?.completed, false);
  } finally {
    ws.cleanup();
  }
});

test('without an explicit plan the default fresh→resume contract still applies', async () => {
  const { runMemoryHostTurns } = await host();
  const ws = workspace();
  try {
    const invocations: Invocation[] = [];
    const outputs = await runMemoryHostTurns({
      ...baseInput(ws, ['p1', 'p2']),
      runProcess: fakeTransport({ invocations }),
    });
    assert.equal(outputs.length, 2);
    assert.ok(!invocations[0]?.args.includes('resume'));
    assert.ok(invocations[1]?.args.includes('resume'));
    assert.ok(invocations[1]?.args.includes(THREAD));
    assert.equal(outputs[1]?.completion?.completed, true);
  } finally {
    ws.cleanup();
  }
});
