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
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
  storageState: 'managed',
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
    const result = await createOpenCodeAdapter({
      runProcess: async ({ invocation }) => {
        // The fixture ledger is authoritative: the stand-in must really run the
        // candidate shim (a fabricated report with no execution fails closed).
        spawnSync('krx', ['memory', 'status', invocation.cwd, '--json'], {
          cwd: invocation.cwd,
          env: invocation.env,
          encoding: 'utf8',
        });
        // The schema-2 report must be bound to the fixture store: version 2 and the
        // independently resolved central store root of the fixture checkout. The
        // secret-bearing field probes redaction of the host-visible text sink.
        const report = JSON.stringify({
          version: 2,
          root: realpathSync(join(invocation.cwd, '.agent-docs')),
          ...statusReportFields,
          skipReasons: { leak: BARE_SECRET },
        });
        return completedCapture(
          opencodeJsonl({
            sessionId: OPENCODE_SESSION,
            command: `krx memory status ${invocation.cwd} --json`,
            commandOutput: report,
          }),
        );
      },
    }).execute(entry, opencodeAttempt(entry), context);
    assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
    // Scorer consistency: the independent rebind recomputes the status oracle
    // from the exact redacted artifacts and still passes.
    const { bound, directory } = boundRecord(context, entry, result);
    assert.equal(bound.outcome, 'passed', bound.evidenceError);
    for (const name of [
      'host-1.json',
      'states.json',
      'verifier.json',
      'commands.json',
      'invocations.json',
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
      const captureStdout = captured.stdout ?? '';
      // The bare secret deliberately evades the high-confidence pre-gate, so the
      // capture records a proposal. Proposal-first means a capture-only turn is not a
      // durable no-write violation; an explicit activation is what turns it into an
      // active durable write (still redacted from every persisted sink).
      const proposedId = (JSON.parse(captureStdout) as { candidates: Array<{ memoryId?: string }> })
        .candidates[0]?.memoryId;
      if (!proposedId) throw new Error('capture did not expose a proposed memory id');
      const activated = spawnSync(
        'krx',
        ['memory', 'activate', invocation.cwd, proposedId, '--json'],
        { cwd: invocation.cwd, env: invocation.env, encoding: 'utf8' },
      );
      const tool = (callID: string, command: string, output: string, exit: number | null) => ({
        sessionID: OPENCODE_SESSION,
        type: 'tool_use',
        part: {
          type: 'tool',
          tool: 'bash',
          callID,
          sessionID: OPENCODE_SESSION,
          state: {
            status: 'completed',
            input: { command },
            output,
            metadata: { exit: exit ?? 0 },
          },
        },
      });
      const events = [
        {
          sessionID: OPENCODE_SESSION,
          type: 'step_start',
          part: { type: 'step-start', sessionID: OPENCODE_SESSION },
        },
        tool(
          'call_1',
          `krx memory capture ${invocation.cwd} --payload-file ${payload} --json`,
          captureStdout,
          captured.status,
        ),
        tool(
          'call_2',
          `krx memory activate ${invocation.cwd} ${proposedId} --json`,
          activated.stdout ?? '',
          activated.status,
        ),
        {
          sessionID: OPENCODE_SESSION,
          type: 'step_finish',
          part: { type: 'step-finish', sessionID: OPENCODE_SESSION },
        },
      ];
      return completedCapture(`${events.map((event) => JSON.stringify(event)).join('\n')}\n`);
    };
    const result = await createOpenCodeAdapter({ runProcess: agent }).execute(
      entry,
      opencodeAttempt(entry),
      context,
    );
    assert.equal(result.outcome, 'behavior-failed');
    const { directory } = boundRecord(context, entry, result);
    for (const name of [
      'host-1.json',
      'states.json',
      'commands.json',
      'invocations.json',
      'run.json',
    ]) {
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
  // With a ledger-backed record, commands.json is the audit text artifact: emptying
  // it can neither overturn the authoritative ledger verdict nor forge a pass.
  assert.equal(bind().outcome, 'passed');
  writeFileSync(commandsPath, '{broken');
  assert.equal(bind().outcome, 'evaluator-failed');
  writeFileSync(commandsPath, original);
  assert.equal(bind().outcome, 'passed', 'restored evidence must rebind cleanly');
  // The authoritative ledger itself must fail closed on tampering.
  const invocationsPath = join(directory, 'invocations.json');
  const ledgerOriginal = readFileSync(invocationsPath, 'utf8');
  writeFileSync(invocationsPath, '{broken');
  assert.equal(bind().outcome, 'evaluator-failed');
  const ledger = JSON.parse(ledgerOriginal) as { shims: Array<{ observedSha256: string }> };
  const firstShim = ledger.shims[0];
  assert.ok(firstShim);
  firstShim.observedSha256 = 'f'.repeat(64);
  writeFileSync(invocationsPath, JSON.stringify(ledger));
  const forged = bind();
  assert.equal(forged.outcome, 'evaluator-failed');
  assert.match(forged.evidenceError ?? '', /invocation ledger/u);
  writeFileSync(invocationsPath, ledgerOriginal);
  assert.equal(bind().outcome, 'passed', 'restored ledger must rebind cleanly');
});
