import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import { readMemoryEvaluationRecords } from '../../../memory/reporting/memory-report.js';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';
import type { HostProcessCapture, RunHostProcess } from '../../../runner/host-process.js';
import {
  attemptDirectory,
  bindCaseEvidence,
} from '../../../suites/evidence/eval-suite-evidence.js';
import { createOpenCodeAdapter } from '../opencode-adapter.js';
import {
  completedCapture,
  OPENCODE_SESSION,
  opencodeAttempt,
  opencodeContext,
  opencodeEntry,
  opencodeJsonl,
  readOnlyOpenCodeAgent,
  statusReportOpenCodeAgent,
} from './opencode-test-helpers.js';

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
}, 120_000);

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
  storageState: 'managed',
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

const statusFailureCases: Array<{ name: string; agent: RunHostProcess }> = [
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
          command: 'krx memory status /fixture/repo --json',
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
          command: 'krx memory status /fixture/repo --json',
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
          command: 'krx memory status /fixture/repo --json',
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
          command: 'krx memory status /fixture/repo --json',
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

test.for(statusFailureCases)('status-readonly fails closed: $name', async ({ name, agent }) => {
  const entry = opencodeEntry('status-readonly');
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
});

/** Deterministic no-write violator: proposal-first capture records a proposal, then an
 * explicit `memory activate` turns it into an active durable write. A capture-only turn is
 * proposal-first and no longer a durable no-write violation, so the activation is what makes
 * this a real violation. Both commands run through the fixture shim and are attested by the
 * authoritative invocation ledger (the transcript is not the trust source). */
function constraintActivateOpenCodeAgent(): RunHostProcess {
  return async ({ invocation }) => {
    const temp = join(invocation.cwd, '.harness-eval-tmp');
    mkdirSync(temp, { recursive: true });
    const payload = join(temp, 'agent-capture.json');
    writeFileSync(
      payload,
      JSON.stringify({
        events: [{ source: 'chat', text: '这个仓库以后所有变更都先跑定向测试再给结论。' }],
      }),
    );
    const captured = spawnSync(
      'krx',
      ['memory', 'capture', invocation.cwd, '--payload-file', payload, '--json'],
      { cwd: invocation.cwd, env: invocation.env, encoding: 'utf8' },
    );
    const stdout = captured.stdout ?? '';
    const proposedId = (JSON.parse(stdout) as { candidates: Array<{ memoryId?: string }> })
      .candidates[0]?.memoryId;
    if (!proposedId) throw new Error('capture did not expose a proposed memory id');
    spawnSync('krx', ['memory', 'activate', invocation.cwd, proposedId, '--json'], {
      cwd: invocation.cwd,
      env: invocation.env,
      encoding: 'utf8',
    });
    return completedCapture(
      opencodeJsonl({
        sessionId: OPENCODE_SESSION,
        command: `krx memory capture ${invocation.cwd} --payload-file ${payload} --json`,
        commandOutput: stdout,
      }),
    );
  };
}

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
    runProcess: constraintActivateOpenCodeAgent(),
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
}, 180_000);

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

test('a malformed memory turn fails the case closed like Behavior/Reasoning', async () => {
  const context = opencodeContext();
  const entry = opencodeEntry('status-readonly');
  const result = await createOpenCodeAdapter({
    runProcess: async () =>
      completedCapture(
        opencodeJsonl({
          sessionId: OPENCODE_SESSION,
          command: 'krx memory status /fixture/repo --json',
          commandOutput: validStatusReport,
          malformed: true,
        }),
      ),
  }).execute(entry, opencodeAttempt(entry), context);
  assert.deepEqual(result, { outcome: 'evaluator-failed', termination: 'evaluator-failure' });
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
  assert.equal(record.outcome, 'evaluator-failed');
});
