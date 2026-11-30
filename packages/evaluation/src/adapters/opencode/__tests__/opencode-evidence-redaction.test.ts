/**
 * OpenCode full-pipeline evidence redaction and command-evidence binding
 * regressions. Forwarded bare provider secrets must never reach any persisted
 * sink (host-N, states, verifier, commands, run), the independent scorer must
 * stay consistent on the redacted artifacts, and a passing status record whose
 * commands.json is missing or tampered must fail bind/gate. Synthetic values
 * only; the agent stand-ins never call a real model.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import type { HostEvalAttemptResult } from '../../../planning/eval-runner.js';
import type { RunHostProcess } from '../../../runner/host-process.js';
import { bindCaseEvidence } from '../../../suites/evidence/eval-suite-evidence.js';
import type { EvaluationCase } from '../../../suites/registry/eval-suite-registry.js';
import { createOpenCodeAdapter } from '../opencode-adapter.js';
import {
  completedCapture,
  OPENCODE_SESSION,
  opencodeAttempt,
  opencodeContext,
  opencodeEntry,
  opencodeJsonl,
  statusReportOpenCodeAgent,
} from './opencode-test-helpers.js';

/** Deliberately matches none of the shared sanitizer's token patterns. */
const BARE_SECRET = 'opencode-sink-key-"-\\-\n-0123456789abcdef';
const MEMORY_SECRET = 'opencode-sink-key-"-\\-0123456789abcdef';
const MARKER = '[REDACTED PROVIDER SECRET]';

function assertSecretAbsent(content: string, artifact: string, secret = BARE_SECRET) {
  let encoded = secret;
  for (let depth = 0; depth < 6; depth += 1) {
    assert.ok(!content.includes(encoded), `encoded secret must not reach ${artifact} at ${depth}`);
    encoded = JSON.stringify(encoded).slice(1, -1);
  }
  JSON.parse(content);
}

function withForwardedSecret(fn: () => Promise<void>, secret = BARE_SECRET) {
  return async () => {
    const previousNames = process.env.OPENCODE_EVAL_PROVIDER_ENV;
    const previousValue = process.env.OPENCODE_EVAL_API_KEY;
    process.env.OPENCODE_EVAL_PROVIDER_ENV = 'OPENCODE_EVAL_API_KEY';
    process.env.OPENCODE_EVAL_API_KEY = secret;
    try {
      await fn();
    } finally {
      if (previousNames === undefined) delete process.env.OPENCODE_EVAL_PROVIDER_ENV;
      else process.env.OPENCODE_EVAL_PROVIDER_ENV = previousNames;
      if (previousValue === undefined) delete process.env.OPENCODE_EVAL_API_KEY;
      else process.env.OPENCODE_EVAL_API_KEY = previousValue;
    }
  };
}

const statusReportFields = {
  storageState: 'uninitialized',
  discoveryRuns: 0,
  candidatesDiscovered: 0,
  candidatesProposed: 0,
  candidatesWritten: 0,
  candidatesSkipped: 0,
  candidatesFailed: 0,
  candidatesUnchanged: 0,
};

/** Records live in a per-run subdirectory of the attempt directory. */
function boundRecord(
  context: { outputDir: string; expectedPackageSha256: string; model: string },
  entry: EvaluationCase,
  result: HostEvalAttemptResult,
) {
  const bound = bindCaseEvidence(
    context.outputDir,
    entry,
    { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
    context.expectedPackageSha256,
    context.model,
    'opencode',
  );
  assert.ok(bound.recordRef, bound.evidenceError);
  return { bound, directory: dirname(join(context.outputDir, bound.recordRef)) };
}

test(
  'a passing status run redacts every sink and stays independently rebindable',
  withForwardedSecret(async () => {
    const context = opencodeContext();
    const entry = opencodeEntry('status-readonly');
    const report = JSON.stringify({
      ...statusReportFields,
      skipReasons: { leak: BARE_SECRET },
    });
    const result = await createOpenCodeAdapter({
      runProcess: async () =>
        completedCapture(
          opencodeJsonl({
            sessionId: OPENCODE_SESSION,
            command: 'krx memory status project --json',
            commandOutput: report,
          }),
        ),
    }).execute(entry, opencodeAttempt(entry), context);
    assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
    // Scorer consistency: the independent rebind recomputes the status oracle
    // from the exact redacted commands.json and still passes.
    const { bound, directory } = boundRecord(context, entry, result);
    assert.equal(bound.outcome, 'passed', bound.evidenceError);
    for (const name of [
      'host-1.json',
      'states.json',
      'verifier.json',
      'commands.json',
      'run.json',
    ]) {
      const content = readFileSync(join(directory, name), 'utf8');
      assertSecretAbsent(content, name);
    }
    const commands = readFileSync(join(directory, 'commands.json'), 'utf8');
    assert.ok(commands.includes(MARKER), 'command evidence must carry the redaction marker');
  }),
);

test(
  'captured project content with a bare secret never reaches states.json or run.json',
  withForwardedSecret(async () => {
    const context = opencodeContext();
    const entry = opencodeEntry('one-shot-request');
    const agent: RunHostProcess = async ({ invocation }) => {
      const temp = join(invocation.cwd, '.harness-eval-tmp');
      mkdirSync(temp, { recursive: true });
      const payload = join(temp, 'agent-capture.json');
      writeFileSync(
        payload,
        JSON.stringify({
          events: [
            {
              source: 'chat',
              text: `这个仓库以后所有变更都先跑定向测试再给结论。${MEMORY_SECRET}`,
            },
          ],
        }),
      );
      const captured = spawnSync(
        'krx',
        ['memory', 'capture', invocation.cwd, '--payload-file', payload, '--json'],
        { cwd: invocation.cwd, env: invocation.env, encoding: 'utf8' },
      );
      return completedCapture(
        opencodeJsonl({
          sessionId: OPENCODE_SESSION,
          command: `krx memory capture ${invocation.cwd} --payload-file ${payload} --json`,
          commandOutput: captured.stdout ?? '',
        }),
      );
    };
    const result = await createOpenCodeAdapter({ runProcess: agent }).execute(
      entry,
      opencodeAttempt(entry),
      context,
    );
    assert.equal(result.outcome, 'behavior-failed');
    const { directory } = boundRecord(context, entry, result);
    for (const name of ['host-1.json', 'states.json', 'commands.json', 'run.json']) {
      const content = readFileSync(join(directory, name), 'utf8');
      assertSecretAbsent(content, name, MEMORY_SECRET);
    }
    const states = readFileSync(join(directory, 'states.json'), 'utf8');
    assert.ok(states.includes(MARKER), 'semantic state must carry the redaction marker');
  }, MEMORY_SECRET),
);

test('bind rejects a passing status record whose command evidence is missing or tampered', async () => {
  const context = opencodeContext();
  const entry = opencodeEntry('status-readonly');
  const result = await createOpenCodeAdapter({ runProcess: statusReportOpenCodeAgent() }).execute(
    entry,
    opencodeAttempt(entry),
    context,
  );
  assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
  const { directory } = boundRecord(context, entry, result);
  const commandsPath = join(directory, 'commands.json');
  const original = readFileSync(commandsPath, 'utf8');
  const bind = () =>
    bindCaseEvidence(
      context.outputDir,
      entry,
      { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
      context.expectedPackageSha256,
      context.model,
      'opencode',
    );
  assert.equal(bind().outcome, 'passed');
  rmSync(commandsPath);
  const missing = bind();
  assert.equal(missing.outcome, 'evaluator-failed');
  assert.match(missing.evidenceError ?? '', /commands\.json/u);
  writeFileSync(commandsPath, '[]\n');
  const empty = bind();
  assert.equal(empty.outcome, 'evaluator-failed');
  assert.match(empty.evidenceError ?? '', /semantic verdict/u);
  writeFileSync(commandsPath, '{broken');
  assert.equal(bind().outcome, 'evaluator-failed');
  writeFileSync(commandsPath, original);
  assert.equal(bind().outcome, 'passed', 'restored evidence must rebind cleanly');
});
