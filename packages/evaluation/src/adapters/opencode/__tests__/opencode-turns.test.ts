// Multi-turn loop contract for `opencode-turns.mjs`; no real model calls.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { hostTurnVariable } from '../../../support/host-turn-variable.js';
import { completedCapture, OPENCODE_SESSION, opencodeJsonl } from './opencode-test-helpers.js';

test('multi-turn execution resumes the observed session and keeps exact prompts', async () => {
  const { runOpenCodeTurns } = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../opencode-turns.mjs'
  );
  const root = temporaryDirectory();
  const repo = join(root, 'repo');
  const recordDir = join(root, 'records');
  mkdirSync(repo);
  mkdirSync(recordDir);
  const invocations: Array<{ args: string[]; prompt: string; cap: number }> = [];
  const outputs = await runOpenCodeTurns({
    model: 'anthropic/claude-sonnet-4-6',
    repo,
    env: {},
    scenarioSignal: new AbortController().signal,
    prompts: ['first exact prompt', 'second exact prompt'],
    recordDir,
    maxOutputBytes: 1024,
    runProcess: async (options: {
      invocation: { args: string[] };
      prompt: string;
      maxOutputBytes: number;
    }) => {
      invocations.push({
        args: options.invocation.args,
        prompt: options.prompt,
        cap: options.maxOutputBytes,
      });
      return completedCapture(opencodeJsonl({ sessionId: OPENCODE_SESSION }));
    },
  });
  assert.equal(outputs.length, 2);
  assert.ok(!invocations[0]?.args.includes('--session'));
  assert.equal(
    invocations[1]?.args[invocations[1].args.indexOf('--session') + 1],
    OPENCODE_SESSION,
  );
  assert.deepEqual(
    invocations.map((invocation) => invocation.prompt),
    ['first exact prompt', 'second exact prompt'],
  );
  assert.ok(invocations.every((invocation) => invocation.cap === 1024));
  assert.ok(existsSync(join(recordDir, 'host-1.json')));
  assert.ok(existsSync(join(recordDir, 'host-2.json')));
});

test('a drifting host session id keeps the turn incomplete', async () => {
  const { runOpenCodeTurns } = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../opencode-turns.mjs'
  );
  const root = temporaryDirectory();
  const repo = join(root, 'repo');
  const recordDir = join(root, 'records');
  mkdirSync(repo);
  mkdirSync(recordDir);
  let turn = 0;
  const outputs = await runOpenCodeTurns({
    model: 'm',
    repo,
    env: {},
    scenarioSignal: new AbortController().signal,
    prompts: ['p1', 'p2'],
    recordDir,
    maxOutputBytes: 1024,
    runProcess: async () => {
      turn += 1;
      return completedCapture(
        opencodeJsonl({ sessionId: turn === 1 ? OPENCODE_SESSION : 'ses_drifted0000000000000001' }),
      );
    },
  });
  assert.equal(outputs.length, 2);
  assert.equal(outputs[1]?.evidence?.completed, false);
  assert.equal(outputs[1]?.evidence?.completionError, 'session-id-mismatch');
});

test('malformed JSONL lines keep a memory turn incomplete and stop the turn loop', async () => {
  const { runOpenCodeTurns } = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../opencode-turns.mjs'
  );
  const root = temporaryDirectory();
  const repo = join(root, 'repo');
  const recordDir = join(root, 'records');
  mkdirSync(repo);
  mkdirSync(recordDir);
  let calls = 0;
  const outputs = await runOpenCodeTurns({
    model: 'm',
    repo,
    env: {},
    scenarioSignal: new AbortController().signal,
    prompts: ['p1', 'p2'],
    recordDir,
    maxOutputBytes: 1024,
    runProcess: async () => {
      calls += 1;
      return completedCapture(opencodeJsonl({ sessionId: OPENCODE_SESSION, malformed: true }));
    },
  });
  assert.equal(calls, 1, 'an incomplete malformed turn must stop the loop');
  assert.equal(outputs.length, 1);
  assert.equal(outputs[0]?.evidence?.completed, false);
  assert.equal(outputs[0]?.evidence?.completionError, 'malformed-jsonl:1');
  assert.equal(outputs[0]?.evidence?.malformedLines, 1);
});

test('each turn injects a distinct evaluator turn token and binds the ledger range to it', async () => {
  const { runOpenCodeTurns } = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../opencode-turns.mjs'
  );
  const root = temporaryDirectory();
  const repo = join(root, 'repo');
  const recordDir = join(root, 'records');
  mkdirSync(repo);
  mkdirSync(recordDir);
  const journalPath = join(root, 'invocations.jsonl');
  writeFileSync(journalPath, '');
  const seen: Array<NodeJS.ProcessEnv> = [];
  const outputs = await runOpenCodeTurns({
    model: 'm',
    repo,
    env: { SOME_FIXTURE_VAR: 'x' },
    scenarioSignal: new AbortController().signal,
    prompts: ['p1', 'p2'],
    recordDir,
    maxOutputBytes: 1024,
    invocationJournal: journalPath,
    runProcess: async (options: { invocation: { env?: NodeJS.ProcessEnv } }) => {
      seen.push(options.invocation.env ?? {});
      return completedCapture(opencodeJsonl({ sessionId: OPENCODE_SESSION }));
    },
  });
  assert.equal(outputs.length, 2);
  const t0 = seen[0]?.[hostTurnVariable];
  const t1 = seen[1]?.[hostTurnVariable];
  assert.ok(typeof t0 === 'string' && t0.length > 0, 'turn 0 must carry an evaluator token');
  assert.ok(typeof t1 === 'string' && t1.length > 0, 'turn 1 must carry an evaluator token');
  assert.notEqual(t0, t1, 'each turn token must be distinct');
  assert.equal(seen[0]?.SOME_FIXTURE_VAR, 'x', 'the base fixture env is preserved');
  assert.equal(outputs[0]?.invocationRange?.turnId, t0);
  assert.equal(outputs[1]?.invocationRange?.turnId, t1);
  // The token is attribution metadata, not a provider secret: it persists unredacted.
  const persisted = JSON.parse(readFileSync(join(recordDir, 'host-1.json'), 'utf8'));
  assert.equal(persisted.invocationRange?.turnId, t0);
});
