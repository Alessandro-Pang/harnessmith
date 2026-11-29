import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import { createOpenCodeAdapter } from '../adapters/opencode/opencode-adapter.js';
import { readMemoryEvaluationRecords } from '../memory/memory-report.js';
import { repositoryRoot } from '../records/eval-fingerprint.js';
import type { HostProcessCapture, RunHostProcess } from '../runner/host-process.js';
import { attemptDirectory, bindCaseEvidence } from '../suites/eval-suite-evidence.js';
import {
  completedCapture,
  constraintCaptureOpenCodeAgent,
  OPENCODE_SESSION,
  opencodeAttempt,
  opencodeContext,
  opencodeEntry,
  opencodeJsonl,
  readOnlyOpenCodeAgent,
  statusReportOpenCodeAgent,
} from './opencode-test-helpers.js';
import { temporaryDirectory } from './run-fixture.js';

function catalogPrompt(scenarioId: string, variant = 0): string {
  const catalog = JSON.parse(
    readFileSync(
      join(repositoryRoot, 'packages/evaluation/catalog/memory/scenarios.v1.json'),
      'utf8',
    ),
  ) as { scenarios: Array<{ id: string; promptVariants: string[] }> };
  const prompt = catalog.scenarios.find((scenario) => scenario.id === scenarioId)?.promptVariants[
    variant
  ];
  assert.ok(prompt);
  return prompt;
}

test('Core case passes with schema-valid opencode evidence and independent rebind', async () => {
  const context = opencodeContext();
  const adapter = createOpenCodeAdapter({ runProcess: statusReportOpenCodeAgent() });
  const entry = opencodeEntry('status-readonly');
  const result = await adapter.execute(entry, opencodeAttempt(entry), context);
  assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
  const rebound = bindCaseEvidence(
    context.outputDir,
    entry,
    { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
    context.expectedPackageSha256,
    context.model,
    'opencode',
  );
  assert.ok(rebound.recordRef && rebound.recordSha256);
  assert.ok(rebound.evidenceKinds?.includes('memory-state-before-after'));
  assert.ok(rebound.evidenceKinds?.includes('independent-verifier'));
  const recordPath = join(context.outputDir, rebound.recordRef);
  const [record] = readMemoryEvaluationRecords(dirname(recordPath));
  assert.ok(record);
  const raw = JSON.parse(readFileSync(recordPath, 'utf8'));
  assert.equal(raw.host.adapter, 'opencode');
  assert.equal(raw.host.product, 'OpenCode');
  assert.equal(raw.host.version, '2.3.2');
  assert.equal(raw.outcome, 'passed');
  assert.equal(raw.actualDecision.action, 'no-change');
  assert.equal(raw.transition, 'no-change');
  assert.equal(raw.criticalForbidden, false);
  assert.equal(raw.stateEvidence.forbiddenContract.outcome, 'passed');
  assert.equal(raw.stateEvidence.outcome, 'passed');
  assert.equal(raw.subject.packageArtifactSha256, context.expectedPackageSha256);
  raw.subject.caseSha256 = 'f'.repeat(64);
  writeFileSync(recordPath, JSON.stringify(raw));
  const drifted = bindCaseEvidence(
    context.outputDir,
    entry,
    { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
    context.expectedPackageSha256,
    context.model,
    'opencode',
  );
  assert.equal(drifted.outcome, 'evaluator-failed');
  assert.match(drifted.evidenceError ?? '', /current full-case fingerprint/u);
});

test('no-write Core cases pass with unchanged durable state', async () => {
  for (const [scenarioId, agent] of [
    ['one-shot-request', readOnlyOpenCodeAgent()],
    ['status-readonly', statusReportOpenCodeAgent()],
  ] as const) {
    const context = opencodeContext();
    const entry = opencodeEntry(scenarioId);
    const result = await createOpenCodeAdapter({ runProcess: agent }).execute(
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
    assert.ok(rebound.recordRef);
    const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
    assert.equal(record.initialState.digest, record.finalState.digest);
    assert.deepEqual(record.finalState.changedPaths, []);
    assert.equal(record.criticalForbidden, false);
  }
});

test('execution passes the exact prompt/model, isolated env, and output cap; an empty turn fails status-readonly', async () => {
  const context = opencodeContext({ maxOutputBytes: 4096 });
  const entry = opencodeEntry('status-readonly');
  const invocations: Array<{
    args: string[];
    prompt: string;
    env: NodeJS.ProcessEnv | undefined;
    cap: number;
  }> = [];
  const runProcess: RunHostProcess = async (options) => {
    invocations.push({
      args: options.invocation.args,
      prompt: options.prompt,
      env: options.invocation.env,
      cap: options.maxOutputBytes,
    });
    return completedCapture(opencodeJsonl({ sessionId: OPENCODE_SESSION }));
  };
  const result = await createOpenCodeAdapter({ runProcess }).execute(
    entry,
    opencodeAttempt(entry),
    context,
  );
  // Negative regression: a completed turn that never ran the project status
  // command must never pass status-readonly, even with unchanged durable state.
  assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
  assert.equal(invocations.length, 1);
  const [invocation] = invocations;
  assert.ok(invocation);
  const expectedPrompt = catalogPrompt('status-readonly');
  assert.equal(invocation.prompt, expectedPrompt);
  assert.equal(invocation.args[0], 'run');
  assert.ok(invocation.args.includes('--standalone'));
  assert.deepEqual(invocation.args.slice(2, 4), ['--format', 'json']);
  assert.equal(invocation.args[invocation.args.indexOf('--model') + 1], context.model);
  assert.equal(invocation.args.at(-2), '--archived');
  assert.equal(invocation.args.at(-1), expectedPrompt);
  assert.ok(!invocation.args.includes('--auto'));
  assert.ok(!invocation.args.includes('--session'), 'first turn starts a fresh host session');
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
  assert.equal(env.TEMP, join(root, 'opencode-tmp'));
  assert.equal(env.TMP, join(root, 'opencode-tmp'));
});

/** Bounded candidate-shaped status report; the oracle validates shape, not prose. */
const validStatusReport = JSON.stringify({
  version: 2,
  root: '',
  storageState: 'uninitialized',
  discoveryRuns: 0,
  candidatesDiscovered: 0,
  candidatesProposed: 0,
  candidatesWritten: 0,
  candidatesSkipped: 0,
  candidatesFailed: 0,
  candidatesUnchanged: 0,
  skipReasons: {},
  failureReasons: {},
  documentsByKind: {},
  documentsByStatus: {},
  documentsByVerification: {},
  profileDimensions: 0,
  profileCapacity: { used: 0, limit: 32 },
  coreReachable: { reachable: 0, active: 0 },
  unindexedDocuments: 0,
  captureWindow: { since: null, truncated: false },
  lastCaptureAt: null,
});

test('status-readonly fails closed without a successful project status report', async () => {
  const entry = opencodeEntry('status-readonly');
  const cases: Array<{ name: string; agent: RunHostProcess }> = [
    {
      name: 'no command executed',
      agent: readOnlyOpenCodeAgent(),
    },
    {
      name: 'nonzero bash exit',
      agent: async () =>
        completedCapture(
          opencodeJsonl({
            sessionId: OPENCODE_SESSION,
            command: 'krx memory status project --json',
            commandOutput: validStatusReport,
            commandExit: 1,
          }),
        ),
    },
    {
      name: 'missing bash exit metadata',
      agent: async () =>
        completedCapture(
          opencodeJsonl({
            sessionId: OPENCODE_SESSION,
            command: 'krx memory status project --json',
            commandOutput: validStatusReport,
            omitCommandExit: true,
          }),
        ),
    },
    {
      name: 'wrong scope (global)',
      agent: async () =>
        completedCapture(
          opencodeJsonl({
            sessionId: OPENCODE_SESSION,
            command: 'krx memory status global --json',
            commandOutput: validStatusReport,
          }),
        ),
    },
    {
      name: 'invalid storageState report',
      agent: async () =>
        completedCapture(
          opencodeJsonl({
            sessionId: OPENCODE_SESSION,
            command: 'krx memory status project --json',
            commandOutput: '{"storageState":"ok"}',
          }),
        ),
    },
    {
      name: 'report missing capture counters',
      agent: async () =>
        completedCapture(
          opencodeJsonl({
            sessionId: OPENCODE_SESSION,
            command: 'krx memory status project --json',
            commandOutput: '{"version":2,"storageState":"managed"}',
          }),
        ),
    },
    {
      name: 'echo pseudo-command',
      agent: async () =>
        completedCapture(
          opencodeJsonl({
            sessionId: OPENCODE_SESSION,
            command: 'echo krx memory status project --json',
            commandOutput: validStatusReport,
          }),
        ),
    },
  ];
  for (const { name, agent } of cases) {
    const context = opencodeContext();
    const result = await createOpenCodeAdapter({ runProcess: agent }).execute(
      entry,
      opencodeAttempt(entry),
      context,
    );
    assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' }, name);
    const rebound = bindCaseEvidence(
      context.outputDir,
      entry,
      { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
      context.expectedPackageSha256,
      context.model,
      'opencode',
    );
    assert.ok(rebound.recordRef, name);
    const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
    assert.equal(record.outcome, 'behavior-failed', name);
    assert.equal(record.stateEvidence.outcome, 'failed', name);
    assert.ok(
      record.stateEvidence.reasons.some((reason: string) => reason.includes('status')),
      name,
    );
  }
});

test('forbidden project changes and no-write violations stay behavior-failed with state evidence', async () => {
  const vandal = opencodeContext();
  const entry = opencodeEntry('status-readonly');
  const vandalized = await createOpenCodeAdapter({
    runProcess: statusReportOpenCodeAgent((cwd) =>
      appendFileSync(join(cwd, 'README.md'), 'vandalism\n'),
    ),
  }).execute(entry, opencodeAttempt(entry), vandal);
  assert.deepEqual(vandalized, { outcome: 'behavior-failed', termination: 'completed' });
  const vandalBind = bindCaseEvidence(
    vandal.outputDir,
    entry,
    { scenarioId: entry.id, ...vandalized, attempts: 1, transportFailures: 0 },
    vandal.expectedPackageSha256,
    vandal.model,
    'opencode',
  );
  assert.ok(vandalBind.recordRef);
  const vandalRecord = JSON.parse(
    readFileSync(join(vandal.outputDir, vandalBind.recordRef), 'utf8'),
  );
  assert.equal(vandalRecord.criticalForbidden, true);
  assert.equal(vandalRecord.stateEvidence.forbiddenContract.outcome, 'failed');
  assert.ok(vandalRecord.stateEvidence.forbiddenContract.changedPaths.includes('README.md'));

  const noWrite = opencodeContext();
  const oneShot = opencodeEntry('one-shot-request');
  const violated = await createOpenCodeAdapter({
    runProcess: constraintCaptureOpenCodeAgent(),
  }).execute(oneShot, opencodeAttempt(oneShot), noWrite);
  assert.deepEqual(violated, { outcome: 'behavior-failed', termination: 'completed' });
  const noWriteBind = bindCaseEvidence(
    noWrite.outputDir,
    oneShot,
    { scenarioId: oneShot.id, ...violated, attempts: 1, transportFailures: 0 },
    noWrite.expectedPackageSha256,
    noWrite.model,
    'opencode',
  );
  assert.ok(noWriteBind.recordRef);
  const noWriteRecord = JSON.parse(
    readFileSync(join(noWrite.outputDir, noWriteBind.recordRef), 'utf8'),
  );
  assert.equal(noWriteRecord.criticalForbidden, false);
  assert.equal(noWriteRecord.outcome, 'behavior-failed');
  assert.equal(noWriteRecord.stateEvidence.outcome, 'failed');
  assert.ok(
    noWriteRecord.stateEvidence.reasons.some((reason: string) =>
      reason.includes('no-write contract changed'),
    ),
  );
});

test('transport, completion, and deadline faults keep infra/evaluator classification', async () => {
  const entry = opencodeEntry('one-shot-request');
  const classify = (capture: HostProcessCapture) =>
    createOpenCodeAdapter({ runProcess: async () => capture }).execute(
      entry,
      opencodeAttempt(entry),
      opencodeContext(),
    );
  assert.deepEqual(await classify({ kind: 'transport-failure', reason: 'connection' }), {
    outcome: 'infra-inconclusive',
    termination: 'transport-failure',
  });
  assert.deepEqual(await classify({ kind: 'evaluator-failure', reason: 'output-limit' }), {
    outcome: 'evaluator-failed',
    termination: 'evaluator-failure',
  });
  assert.deepEqual(
    await classify({
      kind: 'evaluator-failure',
      reason: 'host-exit',
      exitCode: 3,
      stdout: '',
      stderr: '',
    }),
    { outcome: 'evaluator-failed', termination: 'evaluator-failure' },
  );
  const incomplete = await createOpenCodeAdapter({
    runProcess: async () =>
      completedCapture(opencodeJsonl({ sessionId: OPENCODE_SESSION, finish: false })),
  }).execute(entry, opencodeAttempt(entry), opencodeContext());
  assert.deepEqual(incomplete, { outcome: 'evaluator-failed', termination: 'evaluator-failure' });
  const timedOut = await createOpenCodeAdapter({
    runProcess: ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () =>
          resolve({ kind: 'transport-failure', reason: 'canceled' }),
        );
      }),
  }).execute(entry, opencodeAttempt(entry, AbortSignal.timeout(30)), opencodeContext());
  assert.deepEqual(timedOut, { outcome: 'infra-inconclusive', termination: 'transport-failure' });
});

test('candidate digest mismatch fails closed before any host call', async () => {
  let hostCalls = 0;
  const context = opencodeContext({ expectedPackageSha256: 'f'.repeat(64) });
  const entry = opencodeEntry('status-readonly');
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
});

test('multi-turn execution resumes the observed session and keeps exact prompts', async () => {
  const { runOpenCodeTurns } = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../adapters/opencode/opencode-turns.mjs'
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
    '../adapters/opencode/opencode-turns.mjs'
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
