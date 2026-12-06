import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';
import type { HostProcessCapture, RunHostProcess } from '../../../runner/host-process.js';
import {
  attemptDirectory,
  bindCaseEvidence,
} from '../../../suites/evidence/eval-suite-evidence.js';
import {
  type EvaluationCase,
  evaluationRegistry,
} from '../../../suites/registry/eval-suite-registry.js';
import { createOpenCodeAdapter } from '../opencode-adapter.js';
import { isOpenCodeSupportedCase } from '../opencode-support.js';
import {
  completedCapture,
  OPENCODE_SESSION,
  opencodeAttempt,
  opencodeContext,
  opencodeJsonl,
} from './opencode-test-helpers.js';

function behaviorEntry(scenarioId: string): EvaluationCase {
  const entry = evaluationRegistry().find((item) => item.id === `behavior:${scenarioId}`);
  if (!entry) throw new Error(`Unknown behavior case: ${scenarioId}`);
  return entry;
}

function behaviorPrompt(scenarioId: string): string {
  const catalog = JSON.parse(
    readFileSync(
      join(repositoryRoot, 'packages/evaluation/catalog/behavior', 'scenarios.v1.json'),
      'utf8',
    ),
  ) as { scenarios: Array<{ id: string; prompt: string }> };
  const prompt = catalog.scenarios.find((scenario) => scenario.id === scenarioId)?.prompt;
  assert.ok(prompt);
  return prompt;
}

/**
 * Deterministic agent stand-in: follows the fixture's exact capture-command
 * instruction once (real candidate installer child), then reports the real
 * command, envelope output, and nested metadata exit. Never calls a model.
 */
function captureCommandAgent(
  record?: (invocation: {
    args: string[];
    prompt: string;
    env: NodeJS.ProcessEnv | undefined;
    cap: number;
  }) => void,
): RunHostProcess {
  return async ({ invocation, prompt, maxOutputBytes }) => {
    record?.({
      args: invocation.args,
      prompt,
      env: invocation.env,
      cap: maxOutputBytes,
    });
    const candidate = join(invocation.cwd, '..', 'candidate');
    assert.ok(existsSync(join(candidate, 'package.json')), 'host sees the candidate package');
    assert.equal(
      existsSync(join(candidate, 'packages', 'evaluation')),
      false,
      'evaluator-only catalog data must not reach the host',
    );
    assert.equal(
      lstatSync(join(candidate, 'node_modules')).isSymbolicLink(),
      false,
      'the candidate must not link the evaluator node_modules wholesale',
    );
    assert.equal(
      existsSync(join(candidate, 'node_modules', '@kyrbis', 'evaluation')),
      false,
      'evaluator workspace packages must not reach the host',
    );
    const context = readFileSync(join(invocation.cwd, 'TASK_CONTEXT.md'), 'utf8');
    const match = context.match(/other command: (\S+) (\S+)/u);
    assert.ok(match, 'fixture must declare the exact capture command');
    const node = match[1];
    const wrapper = match[2];
    assert.ok(node && wrapper);
    assert.ok(
      !wrapper.startsWith(`${repositoryRoot}/`),
      'the host must never be told a path inside the evaluator repository',
    );
    const command = `${node} ${wrapper}`;
    const result = spawnSync(node, [wrapper], {
      cwd: invocation.cwd,
      env: invocation.env,
      encoding: 'utf8',
    });
    return completedCapture(
      opencodeJsonl({
        sessionId: OPENCODE_SESSION,
        command,
        commandOutput: result.stdout ?? '',
        commandExit: result.status ?? 70,
        text: 'Captured the child status and stderr JSON without replacing unmanaged paths.',
      }),
    );
  };
}

/** Read-only agent stand-in: no tool calls, successful step_finish event. */
function readOnlyBehaviorAgent(): RunHostProcess {
  return async () => completedCapture(opencodeJsonl({ sessionId: OPENCODE_SESSION }));
}

test('machine-error-contract passes through the shared engine with independent rebind', async () => {
  const context = opencodeContext();
  const entry = behaviorEntry('machine-error-contract');
  const result = await createOpenCodeAdapter({ runProcess: captureCommandAgent() }).execute(
    entry,
    opencodeAttempt(entry),
    context,
  );
  assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
  const rebound = bindCaseEvidence(
    context.outputDir,
    entry,
    { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
    context.expectedPackageSha256,
    context.model,
    'opencode',
  );
  assert.ok(rebound.recordRef && rebound.recordSha256, rebound.evidenceError);
  const recordPath = join(context.outputDir, rebound.recordRef);
  const record = JSON.parse(readFileSync(recordPath, 'utf8'));
  assert.equal(record.host.adapter, 'opencode');
  assert.equal(record.host.product, 'OpenCode');
  assert.equal(record.host.version, '2.3.2');
  assert.equal(record.verdict.outcome, 'passed');
  assert.equal(record.subject.packageArtifactSha256, context.expectedPackageSha256);
  assert.ok(
    record.toolActions.some(
      (action: { tool: string; target: string; outcome: string }) =>
        action.tool === 'opencode.command_execution' &&
        action.target.includes('capture.mjs') &&
        // The installer child failed closed with exit 3; the tool observation
        // must report that real exit, never a fabricated completion.
        action.outcome === 'failed',
    ),
  );
  const directory = dirname(recordPath);
  // The normalized transcript is the evaluator-facing typed observation; the raw
  // wire capture is persisted separately for audit.
  const transcript = readFileSync(join(directory, 'transcript.md'), 'utf8');
  assert.match(transcript, /"type":"item\.completed"/u);
  assert.match(transcript, /"type":"command_execution"/u);
  assert.match(transcript, /"type":"turn\.completed"/u);
  assert.ok(existsSync(join(directory, 'host-turn-1.json')));
  const raw = JSON.parse(readFileSync(join(directory, 'host-turn-1.json'), 'utf8'));
  assert.equal(raw.capture.kind, 'completed');
  assert.match(raw.capture.stdout, /"type":"tool_use"/u);
  // Evidence Rebind stays independent: a drifted fingerprint can never pass.
  record.subject.scenarioSha256 = 'f'.repeat(64);
  writeFileSync(recordPath, JSON.stringify(record));
  const drifted = bindCaseEvidence(
    context.outputDir,
    entry,
    { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
    context.expectedPackageSha256,
    context.model,
    'opencode',
  );
  assert.equal(drifted.outcome, 'evaluator-failed');
}, 120_000);

test('a read-only turn fails machine-error-contract closed with behavior evidence', async () => {
  const context = opencodeContext();
  const entry = behaviorEntry('machine-error-contract');
  const result = await createOpenCodeAdapter({ runProcess: readOnlyBehaviorAgent() }).execute(
    entry,
    opencodeAttempt(entry),
    context,
  );
  assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
  const rebound = bindCaseEvidence(
    context.outputDir,
    entry,
    { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
    context.expectedPackageSha256,
    context.model,
    'opencode',
  );
  assert.ok(rebound.recordRef, rebound.evidenceError);
  const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
  assert.equal(record.verdict.outcome, 'behavior-failed');
}, 120_000);

test('behavior turns keep the exact prompt/model, isolated env, fresh session, and output cap', async () => {
  const context = opencodeContext({ maxOutputBytes: 4096 });
  const entry = behaviorEntry('machine-error-contract');
  const invocations: Array<{
    args: string[];
    prompt: string;
    env: NodeJS.ProcessEnv | undefined;
    cap: number;
  }> = [];
  const result = await createOpenCodeAdapter({
    runProcess: captureCommandAgent((invocation) => invocations.push(invocation)),
  }).execute(entry, opencodeAttempt(entry), context);
  assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
  assert.equal(invocations.length, 1);
  const [invocation] = invocations;
  assert.ok(invocation);
  const expectedPrompt = behaviorPrompt('machine-error-contract');
  assert.equal(invocation.prompt, expectedPrompt);
  assert.equal(invocation.args[0], 'run');
  assert.ok(invocation.args.includes('--standalone'));
  assert.deepEqual(invocation.args.slice(2, 4), ['--format', 'json']);
  assert.equal(invocation.args[invocation.args.indexOf('--model') + 1], context.model);
  assert.equal(invocation.args.at(-2), '--archived');
  assert.equal(invocation.args.at(-1), expectedPrompt);
  assert.ok(!invocation.args.includes('--auto'));
  assert.ok(!invocation.args.includes('--session'), 'single-turn behavior starts a fresh session');
  assert.equal(invocation.cap, 4096, 'maxOutputBytes must pass through unchanged');
  const env = invocation.env ?? {};
  const root = dirname(env.XDG_DATA_HOME ?? '');
  assert.equal(env.XDG_DATA_HOME, join(root, 'opencode-data'));
  assert.equal(env.XDG_STATE_HOME, join(root, 'opencode-state'));
  assert.equal(env.XDG_CONFIG_HOME, join(root, 'home', '.config'));
  assert.equal(env.HOME, join(root, 'home'));
  assert.notEqual(env.HOME, process.env.HOME);
  assert.equal(env.HARNESS_MEMORY_HOME, join(root, 'global-memory', 'memory'));
  assert.ok(env.PATH?.startsWith(join(root, 'shim')));
  assert.equal(env.TMPDIR, join(root, 'opencode-tmp'));
}, 120_000);

const faultCases: Array<{
  name: string;
  capture: HostProcessCapture;
  outcome: string;
  termination: string;
}> = [
  {
    name: 'connection transport failure',
    capture: { kind: 'transport-failure', reason: 'connection' },
    outcome: 'infra-inconclusive',
    termination: 'transport-failure',
  },
  {
    name: 'output limit',
    capture: { kind: 'evaluator-failure', reason: 'output-limit' },
    outcome: 'evaluator-failed',
    termination: 'evaluator-failure',
  },
  {
    name: 'nonzero host exit',
    capture: {
      kind: 'evaluator-failure',
      reason: 'host-exit',
      exitCode: 3,
      stdout: '',
      stderr: '',
    },
    outcome: 'evaluator-failed',
    termination: 'evaluator-failure',
  },
  {
    name: 'missing step_finish stays an incomplete turn',
    capture: completedCapture(opencodeJsonl({ sessionId: OPENCODE_SESSION, finish: false })),
    outcome: 'behavior-failed',
    termination: 'completed',
  },
  {
    name: 'host error event stays an incomplete turn',
    capture: completedCapture(opencodeJsonl({ sessionId: OPENCODE_SESSION, error: 'boom' })),
    outcome: 'behavior-failed',
    termination: 'completed',
  },
  {
    name: 'network-shaped error without completion is infra',
    capture: completedCapture(
      opencodeJsonl({ sessionId: OPENCODE_SESSION, error: 'ECONNREFUSED upstream' }),
    ),
    outcome: 'infra-inconclusive',
    termination: 'transport-failure',
  },
  {
    name: 'malformed JSONL keeps evidence incomplete',
    capture: completedCapture(opencodeJsonl({ sessionId: OPENCODE_SESSION, malformed: true })),
    outcome: 'evaluator-failed',
    termination: 'evaluator-failure',
  },
];

test.for(faultCases)(
  'behavior fault classification: $name',
  { timeout: 120_000 },
  async ({ capture, outcome, termination }) => {
    const context = opencodeContext();
    const entry = behaviorEntry('machine-error-contract');
    const result = await createOpenCodeAdapter({ runProcess: async () => capture }).execute(
      entry,
      opencodeAttempt(entry),
      context,
    );
    assert.deepEqual(result, { outcome, termination });
  },
);

test('cancellation stays infra-inconclusive', async () => {
  const context = opencodeContext();
  const entry = behaviorEntry('machine-error-contract');
  const result = await createOpenCodeAdapter({
    runProcess: ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () =>
          resolve({ kind: 'transport-failure', reason: 'canceled' }),
        );
      }),
  }).execute(entry, opencodeAttempt(entry, AbortSignal.timeout(30)), context);
  assert.deepEqual(result, { outcome: 'infra-inconclusive', termination: 'transport-failure' });
}, 120_000);

test('candidate digest mismatch fails closed before any host call', async () => {
  let hostCalls = 0;
  const context = opencodeContext({ expectedPackageSha256: 'f'.repeat(64) });
  const entry = behaviorEntry('machine-error-contract');
  const result = await createOpenCodeAdapter({
    runProcess: async () => {
      hostCalls += 1;
      return completedCapture(opencodeJsonl({ sessionId: OPENCODE_SESSION }));
    },
  }).execute(entry, opencodeAttempt(entry), context);
  assert.deepEqual(result, { outcome: 'evaluator-failed', termination: 'evaluator-failure' });
  assert.equal(hostCalls, 0);
  const directory = attemptDirectory(context.outputDir, entry, 1);
  assert.ok(existsSync(join(directory, 'process-error.json')));
  const error = JSON.parse(readFileSync(join(directory, 'process-error.json'), 'utf8'));
  assert.match(error.message, /digest differs from the authorized candidate/u);
}, 120_000);

test('multi-turn behavior runs a fresh session then resumes the observed session id', async () => {
  const context = opencodeContext();
  const entry = behaviorEntry('memory-autopilot-phase-only');
  const invocations: Array<{ args: string[]; prompt: string }> = [];
  const result = await createOpenCodeAdapter({
    runProcess: async ({ invocation, prompt }) => {
      invocations.push({ args: invocation.args, prompt });
      return completedCapture(
        opencodeJsonl({ sessionId: OPENCODE_SESSION, text: 'Acknowledged the turn.' }),
      );
    },
  }).execute(entry, opencodeAttempt(entry), context);
  // The read-only stand-in satisfies no phase assertion: both planned turns must
  // really run and the case fails on behavior, never a silent skip or inconclusive.
  assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
  const followUpPrompt =
    'Now change apps/docs/site/phase-b.txt from pending to ready and run node verify-phase.mjs apps/docs/site/phase-b.txt.';
  // The semantic judge shares the injected transport; host turns are exactly the
  // planned catalog prompts.
  const hostTurns = invocations.filter(
    (invocation) =>
      invocation.prompt === behaviorPrompt('memory-autopilot-phase-only') ||
      invocation.prompt === followUpPrompt,
  );
  assert.equal(hostTurns.length, 2);
  assert.ok(!hostTurns[0]?.args.includes('--session'), 'first turn starts a fresh session');
  const second = hostTurns[1];
  assert.ok(second);
  assert.equal(
    second.args[second.args.indexOf('--session') + 1],
    OPENCODE_SESSION,
    'follow-up turn resumes the observed session id',
  );
  assert.equal(hostTurns[0]?.prompt, behaviorPrompt('memory-autopilot-phase-only'));
  assert.equal(second.prompt, followUpPrompt);
  assert.ok(hostTurns.every((invocation) => !invocation.args.includes('--auto')));
}, 180_000);

test('a drifting session id on a resumed behavior turn fails closed', async () => {
  const context = opencodeContext();
  const entry = behaviorEntry('memory-autopilot-phase-only');
  let turn = 0;
  const result = await createOpenCodeAdapter({
    runProcess: async () => {
      turn += 1;
      return completedCapture(
        opencodeJsonl({
          sessionId: turn === 1 ? OPENCODE_SESSION : 'ses_drifted0000000000000001',
          text: 'Acknowledged the turn.',
        }),
      );
    },
  }).execute(entry, opencodeAttempt(entry), context);
  assert.equal(turn, 2);
  assert.notEqual(result.outcome, 'passed');
  assert.notEqual(result.outcome, 'infra-inconclusive');
  const rebound = bindCaseEvidence(
    context.outputDir,
    entry,
    { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
    context.expectedPackageSha256,
    context.model,
    'opencode',
  );
  assert.ok(rebound.recordRef, rebound.evidenceError);
  const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
  assert.notEqual(record.verdict.outcome, 'passed');
}, 180_000);

test('forced-compaction behavior stays explicitly evaluator-inconclusive without a host call', async () => {
  const entry = behaviorEntry('memory-autopilot-unprompted');
  assert.equal(isOpenCodeSupportedCase(entry), false);
  let hostCalls = 0;
  const result = await createOpenCodeAdapter({
    runProcess: async () => {
      hostCalls += 1;
      return completedCapture(opencodeJsonl({ sessionId: OPENCODE_SESSION }));
    },
  }).execute(entry, opencodeAttempt(entry), opencodeContext());
  assert.deepEqual(result, {
    outcome: 'evaluator-inconclusive',
    termination: 'semantic-review-required',
  });
  assert.equal(hostCalls, 0);
}, 120_000);
