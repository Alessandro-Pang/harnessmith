/**
 * Coverage driver for claude-turns runClaudeTurns and claude-adapter
 * createClaudeAdapter. Uses a minimal fake fixture and an injected transport, so
 * no real Claude model, candidate install, network, or git runs.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClaudeAdapter } from '../adapters/claude/claude-adapter.js';
import type { ClaudeFixture } from '../adapters/claude/claude-fixture.js';
import {
  type ClaudeProcessCapture,
  DEFAULT_CLAUDE_CAPABILITIES,
} from '../adapters/claude/claude-transport.js';
import { runClaudeTurns } from '../adapters/claude/claude-turns.js';
import { evaluationRegistry } from '../suites/eval-suite-registry.js';

const SESSION = '11111111-2222-4333-8444-555555555555';
const streamJson = (sessionId: string, subtype = 'success') =>
  `${[
    {
      type: 'system',
      subtype: 'init',
      session_id: sessionId,
      model: 'm',
      permissionMode: 'acceptEdits',
    },
    {
      type: 'result',
      subtype,
      is_error: subtype !== 'success',
      result: 'done',
      session_id: sessionId,
    },
  ]
    .map((e) => JSON.stringify(e))
    .join('\n')}\n`;
const completed = (stdout: string): ClaudeProcessCapture => ({
  kind: 'completed',
  exitCode: 0,
  stdout,
  stderr: '',
});
const sessionIdFromArgs = (args: readonly string[]) => {
  for (const flag of ['--session-id', '--resume']) {
    const i = args.indexOf(flag);
    if (i >= 0 && args[i + 1]) return args[i + 1] as string;
  }
  throw new Error('no session id');
};

const root = mkdtempSync(join(tmpdir(), 'kyrbis-claude-turns-cov-'));
const turnsFixture = (scenarioId: string, taskCount: number, variant = 0): ClaudeFixture => {
  const repo = join(root, `repo-${scenarioId}-${taskCount}-${variant}`);
  const memory = join(root, `mem-${scenarioId}-${taskCount}-${variant}`, 'memory');
  const recordDir = join(root, `rec-${scenarioId}-${taskCount}-${variant}`);
  mkdirSync(repo, { recursive: true });
  mkdirSync(memory, { recursive: true });
  mkdirSync(recordDir, { recursive: true });
  const unused = () => {
    throw new Error('not used');
  };
  return {
    runId: 'turns-cov',
    root,
    repo,
    home: root,
    memory,
    personal: root,
    temp: join(repo, '.harness-eval-tmp'),
    packageRoot: root,
    configDir: root,
    shimDir: root,
    recordDir,
    nodeBin: process.execPath,
    outerBin: '',
    harnessBin: '',
    scenario: {
      id: scenarioId,
      scope: 'global-profile',
      expectedDecision: 'no-write',
      expectedAction: 'no-change',
      promptVariants: ['exact prompt', 'second prompt'],
      setup: { globalMemory: 'empty', projectMemory: 'empty', taskCount },
    },
    variant,
    scope: 'global',
    packageVersion: '0.0.0',
    packageArtifactSha256: '0'.repeat(64),
    run: unused,
    checked: unused,
    snapshot: () => ({ files: {} }),
    semanticState: () => ({ global: {}, project: {} }),
    env: {},
  };
};

try {
  // --- multi-turn resume ----------------------------------------------------
  const fixture = turnsFixture('resume-mechanics', 3);
  const invocations: string[][] = [];
  const outputs = await runClaudeTurns({
    fixture,
    model: 'm',
    signal: new AbortController().signal,
    maxOutputBytes: 1024,
    capabilities: DEFAULT_CLAUDE_CAPABILITIES,
    runProcess: async (options) => {
      invocations.push(options.invocation.args);
      return completed(streamJson(sessionIdFromArgs(options.invocation.args)));
    },
  });
  assert.equal(outputs.length, 3);
  assert.ok(invocations[0]?.includes('--session-id'));
  assert.ok(invocations[1]?.includes('--resume'));
  assert.ok(outputs.every((o) => o.prompt === 'exact prompt'));
  assert.ok(existsSync(join(fixture.recordDir, 'host-1.json')));
  assert.ok(existsSync(join(fixture.recordDir, 'host-3.json')));
  const persisted = JSON.parse(readFileSync(join(fixture.recordDir, 'host-1.json'), 'utf8'));
  assert.equal(persisted.kind, 'completed');
  assert.equal(persisted.resumed, false);

  // --- fresh session per turn ----------------------------------------------
  const fresh = turnsFixture('cross-session-recall', 2);
  const freshArgs: string[][] = [];
  const freshOutputs = await runClaudeTurns({
    fixture: fresh,
    model: 'm',
    signal: new AbortController().signal,
    maxOutputBytes: 1024,
    capabilities: DEFAULT_CLAUDE_CAPABILITIES,
    runProcess: async (options) => {
      freshArgs.push(options.invocation.args);
      return completed(streamJson(sessionIdFromArgs(options.invocation.args)));
    },
  });
  assert.equal(freshOutputs.length, 2);
  assert.ok(freshArgs.every((a) => a.includes('--session-id') && !a.includes('--resume')));
  assert.notEqual(sessionIdFromArgs(freshArgs[0] ?? []), sessionIdFromArgs(freshArgs[1] ?? []));

  // --- missing prompt variant ----------------------------------------------
  const badVariant = turnsFixture('resume-mechanics', 1, 5);
  await assert.rejects(
    () =>
      runClaudeTurns({
        fixture: badVariant,
        model: 'm',
        signal: new AbortController().signal,
        maxOutputBytes: 1024,
        capabilities: DEFAULT_CLAUDE_CAPABILITIES,
        runProcess: async () => completed(''),
      }),
    /Missing catalog prompt variant/u,
  );

  // --- uninitialized environment -------------------------------------------
  const noEnv = {
    ...turnsFixture('resume-mechanics', 1),
    env: undefined,
  } as unknown as ClaudeFixture;
  await assert.rejects(
    () =>
      runClaudeTurns({
        fixture: noEnv,
        model: 'm',
        signal: new AbortController().signal,
        maxOutputBytes: 1024,
        capabilities: DEFAULT_CLAUDE_CAPABILITIES,
        runProcess: async () => completed(''),
      }),
    /environment is not initialized/u,
  );

  // --- session-id mismatch stops the turn ----------------------------------
  const mismatch = turnsFixture('resume-mechanics', 3);
  const mismatchOutputs = await runClaudeTurns({
    fixture: mismatch,
    model: 'm',
    signal: new AbortController().signal,
    maxOutputBytes: 1024,
    capabilities: DEFAULT_CLAUDE_CAPABILITIES,
    runProcess: async () => completed(streamJson('99999999-9999-4999-8999-999999999999')),
  });
  assert.equal(mismatchOutputs.length, 1);
  assert.equal(mismatchOutputs[0]?.evidence?.completed, false);
  assert.equal(mismatchOutputs[0]?.evidence?.completionError, 'session-id-mismatch');

  // --- transport failure stops without evidence ----------------------------
  const transport = turnsFixture('resume-mechanics', 3);
  const transportOutputs = await runClaudeTurns({
    fixture: transport,
    model: 'm',
    signal: new AbortController().signal,
    maxOutputBytes: 1024,
    capabilities: DEFAULT_CLAUDE_CAPABILITIES,
    runProcess: async () => ({ kind: 'transport-failure', reason: 'connection' }),
  });
  assert.equal(transportOutputs.length, 1);
  assert.equal(transportOutputs[0]?.evidence, undefined);
  const transportPersisted = JSON.parse(
    readFileSync(join(transport.recordDir, 'host-1.json'), 'utf8'),
  );
  assert.equal(transportPersisted.kind, 'transport-failure');
  assert.equal(transportPersisted.reason, 'connection');

  // --- incomplete completion stops -----------------------------------------
  const incomplete = turnsFixture('resume-mechanics', 3);
  const incompleteOutputs = await runClaudeTurns({
    fixture: incomplete,
    model: 'm',
    signal: new AbortController().signal,
    maxOutputBytes: 1024,
    capabilities: DEFAULT_CLAUDE_CAPABILITIES,
    runProcess: async (options) =>
      completed(streamJson(sessionIdFromArgs(options.invocation.args), 'error_max_turns')),
  });
  assert.equal(incompleteOutputs.length, 1);
  assert.equal(incompleteOutputs[0]?.evidence?.completed, false);

  // --- createClaudeAdapter probe + unsupported case ------------------------
  let hostCalls = 0;
  const adapter = createClaudeAdapter({
    probe: async () => ({
      available: true,
      version: 'mock 2.1.74',
      capabilities: { permissionPrompts: false, effort: true },
    }),
    runProcess: async () => {
      hostCalls += 1;
      return completed(streamJson(SESSION));
    },
  });
  assert.equal(adapter.id, 'claude-code');
  assert.equal(adapter.reasoningEffort, 'medium');
  assert.deepEqual(await adapter.probe(), { available: true, version: 'mock 2.1.74' });
  const behavior = evaluationRegistry().find((e) => e.family === 'behavior');
  assert.ok(behavior);
  const result = await adapter.execute(
    behavior,
    {
      scenarioId: behavior.id,
      attempt: 1,
      maxAttempts: 2,
      deadlineMs: Date.now() + 1000,
      signal: new AbortController().signal,
    },
    {
      packageArtifact: '/tmp/unused.tgz',
      expectedPackageSha256: 'a'.repeat(64),
      model: 'm',
      concurrency: 1,
      scenarioBudgetMs: 1000,
      matrixBudgetMs: 1000,
      maxOutputBytes: 1024,
      outputDir: join(root, 'unused-evidence'),
      hostVersion: 'mock',
    },
  );
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(hostCalls, 0);
  const unavailableAdapter = createClaudeAdapter({
    probe: async () => ({ available: false, reason: 'gone' }),
  });
  assert.deepEqual(await unavailableAdapter.probe(), { available: false, reason: 'gone' });
} finally {
  rmSync(root, { recursive: true, force: true });
}

process.stdout.write('OK claude-turns-coverage\n');
