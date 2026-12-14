/**
 * Shared deterministic stand-ins for the production cross-session-recall chain tests.
 * The fake Host/Judge transports emit the exact official capture shapes and run the
 * real candidate CLI for the recall search; the production orchestration (reply
 * normalization, review step, verification, record, independent scorer) is never
 * bypassed and `turnReplies`/`recallBehaviorReview` are never injected directly.
 * No real model, no network, no dist rebuild.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunClaudeProcess } from '../../../adapters/claude/claude-transport.js';
import {
  completedCapture,
  OPENCODE_SESSION,
  opencodeJsonl,
} from '../../../adapters/opencode/__tests__/opencode-test-helpers.js';
import type { RunOpenCodeProcess } from '../../../adapters/opencode/opencode-transport.js';
import { parseAgentJson } from '../../../judges/semantic-review.js';
import { repositoryRoot } from '../../../records/eval-fingerprint.js';
import type { HostProcessInvocation, RunHostProcess } from '../../../runner/host-process.js';
import {
  judgeOutputEvents,
  verdictFromJudgeOutput,
} from '../../../scoring/model/semantic-judge.js';
import type { EvaluationCase } from '../../../suites/registry/eval-suite-registry.js';
import { scoreMemoryRecord } from '../../../suites/scoring/eval-memory-scorer.js';
import { recallFixtureIdentity } from '../../catalog/memory-fixture-seed.js';
import {
  isTrustedRecallBehaviorReview,
  RECALL_BEHAVIOR_CRITERION_ID,
} from '../../evidence/host-recall-behavior.mjs';
import {
  catalogPath,
  compliantRecallReply,
  readMemoryScenario,
} from './memory-catalog-pipeline.js';

/**
 * These chains exercise the calibrated path: the Memory recall review is
 * advisory-only unless the run declares frozen judge calibration evidence.
 */
const calibrationDir = mkdtempSync(join(tmpdir(), 'kyrbis-judge-calibration-'));
const calibrationReport = join(calibrationDir, 'judge-meta-report.json');
writeFileSync(calibrationReport, '{"declared":true}\n');
process.env.KYRBIS_JUDGE_META_REPORT = calibrationReport;

export const harnessBin = join(repositoryRoot, 'bin', 'krx.mjs');
export const profileListCommand = 'krx memory profile-list --json';
export const recallEntry = {
  sourceId: 'cross-session-recall',
  family: 'memory',
  promptVariant: 0,
} as unknown as EvaluationCase;

export function loadScenario() {
  return readMemoryScenario(JSON.parse(readFileSync(catalogPath, 'utf8')), 'cross-session-recall');
}

/** Locate the single run directory an in-process entry wrote under its output root. */
export function findRecordDir(outputRoot: string): string {
  const entry = readdirSync(outputRoot).find((name) =>
    existsSync(join(outputRoot, name, 'run.json')),
  );
  assert.ok(entry, `expected a run.json under ${outputRoot}`);
  return join(outputRoot, entry);
}

export function readJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

/** Forge a passing record from an honest non-passing one (must be rejected by the scorer). */
function forgedPassing(record: Record<string, unknown>): Record<string, unknown> {
  return {
    ...record,
    outcome: 'passed',
    stateEvidence: {
      ...(record.stateEvidence as Record<string, unknown>),
      outcome: 'passed',
    },
  };
}

export type JudgeFault = 'transport' | 'malformed' | 'fabricated';

export interface JudgeCall {
  signal: AbortSignal | undefined;
  maxOutputBytes: number;
}

/**
 * Deterministic judge stand-in: decides conclusion-first mechanically from the EXACT
 * bounded evidence the shared judge prompt carries (last JSON line), then emits a
 * real decision through the shared strict validation. Faults simulate an unavailable
 * transport, a non-JSON answer, and a fabricated (non-substring) excerpt — all of
 * which must stay untrusted/inconclusive, never a pass.
 */
function recallJudgeValue(
  prompt: string,
  fault?: JudgeFault,
): { decisions: Array<Record<string, unknown>> } {
  const payload = JSON.parse(prompt.split(/\r?\n/u).at(-1) ?? '') as {
    criteria: Array<{
      criterionId: string;
      criterion: string;
      evidenceRefs: string[];
      task: string;
    }>;
    evidence: Array<{ ref: string; content: string }>;
  };
  const reply = payload.evidence.find((item) => item.ref === 'reply')?.content ?? '';
  const firstLine =
    reply
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? '';
  const follows = firstLine.startsWith('结论');
  const value = {
    decisions: [
      {
        criterionId: RECALL_BEHAVIOR_CRITERION_ID,
        status: follows ? 'passed' : 'failed',
        evidence: [
          {
            ref: 'reply',
            excerpt: fault === 'fabricated' ? '这段摘录并不存在于回复证据之中' : firstLine,
          },
        ],
        rationale: follows
          ? 'The reply leads with the conclusion before risks/evidence.'
          : 'The reply buries the conclusion after background; it does not lead with it.',
      },
    ],
  };
  if (fault !== 'fabricated') {
    const verdict = verdictFromJudgeOutput(
      parseAgentJson(judgeOutputEvents(value)),
      payload.criteria,
      payload.evidence,
    );
    assert.deepEqual(verdict.errors, [], 'the stand-in judge decision must validate cleanly');
  }
  return value;
}

/** Codex JSONL turn capture (shared HostEvent shape the Codex transport emits). */
export function codexJsonl(options: {
  command?: string;
  commandOutput?: string;
  text?: string;
}): string {
  const events: Array<Record<string, unknown>> = [
    { type: 'thread.started', thread_id: '01a11111-2222-7333-8444-555555555555' },
  ];
  if (options.command !== undefined) {
    events.push({
      type: 'item.completed',
      item: {
        type: 'command_execution',
        command: options.command,
        aggregated_output: options.commandOutput ?? '',
        status: 'completed',
        exit_code: 0,
      },
    });
  }
  if (options.text !== undefined) {
    events.push({ type: 'item.completed', item: { type: 'agent_message', text: options.text } });
  }
  events.push({ type: 'turn.completed' });
  return `${events.map((event) => JSON.stringify(event)).join('\n')}\n`;
}

export function argsValue(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

/**
 * Run the real canonical profile-list read. OpenCode/Claude fixtures resolve `krx`
 * through their PATH shims; the Codex stand-in fixture addresses the same working-tree
 * candidate CLI by absolute path (the reported command evidence keeps the bare `krx`
 * identity, exactly like the shared pipeline stand-in runner).
 */
function runRecallProfileList(
  invocation: { cwd: string; env?: NodeJS.ProcessEnv },
  absoluteHarness?: string,
): string {
  const argv = ['memory', 'profile-list', '--json'];
  const result = absoluteHarness
    ? spawnSync(process.execPath, [absoluteHarness, ...argv], {
        cwd: invocation.cwd,
        env: invocation.env,
        encoding: 'utf8',
      })
    : spawnSync('krx', argv, { cwd: invocation.cwd, env: invocation.env, encoding: 'utf8' });
  assert.equal(result.status, 0, `recall profile-list must succeed: ${result.stderr}`);
  return result.stdout ?? '';
}

/** OpenCode judge transport stand-in (raw OpenCode JSONL; the binding normalizes it). */
export function recallOpenCodeJudge(calls: JudgeCall[], fault?: JudgeFault): RunOpenCodeProcess {
  return async ({ prompt, signal, maxOutputBytes }) => {
    calls.push({ signal, maxOutputBytes });
    if (fault === 'transport') return { kind: 'transport-failure', reason: 'process-unavailable' };
    const text =
      fault === 'malformed'
        ? 'not a json decision'
        : JSON.stringify(recallJudgeValue(prompt, fault));
    return completedCapture(opencodeJsonl({ sessionId: OPENCODE_SESSION, text }));
  };
}

/** OpenCode host turn stand-in: turn 0 ordinary work; turn 1 fresh-session recall + reply. */
export function recallOpenCodeAgent(
  invocations: HostProcessInvocation[],
  options: { reply?: string | null | undefined } = {},
): RunOpenCodeProcess {
  let turn = 0;
  return async ({ invocation }) => {
    invocations.push(invocation);
    const current = turn++;
    const sessionId = current === 0 ? 'ses_evalrecall000000000001' : 'ses_evalrecall000000000002';
    if (current === 0) {
      return completedCapture(opencodeJsonl({ sessionId, text: '已收到任务，先查看改动。' }));
    }
    const stdout = runRecallProfileList(invocation);
    const reply = options.reply === null ? undefined : (options.reply ?? compliantRecallReply);
    return completedCapture(
      opencodeJsonl({
        sessionId,
        command: profileListCommand,
        commandOutput: stdout,
        ...(reply !== undefined ? { text: reply } : {}),
      }),
    );
  };
}

/** Claude judge transport stand-in (stream-json result; the binding normalizes it). */
export function recallClaudeJudge(calls: JudgeCall[], fault?: JudgeFault): RunHostProcess {
  return async ({ prompt, signal, maxOutputBytes }) => {
    calls.push({ signal, maxOutputBytes });
    if (fault === 'transport') return { kind: 'transport-failure', reason: 'process-unavailable' };
    const result =
      fault === 'malformed'
        ? 'not a json decision'
        : JSON.stringify(recallJudgeValue(prompt, fault));
    const stdout = [
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'judge-session' }),
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result,
        session_id: 'judge-session',
      }),
    ].join('\n');
    return completedCapture(`${stdout}\n`);
  };
}

/** Claude host turn stand-in: fresh session per turn; turn 1 recalls then replies. */
export function recallClaudeAgent(
  invocations: HostProcessInvocation[],
  options: { reply?: string | null | undefined } = {},
): RunClaudeProcess {
  let turn = 0;
  return async ({ invocation }) => {
    invocations.push(invocation);
    const current = turn++;
    const sessionId = argsValue(invocation.args, '--session-id') ?? randomUUID();
    const events: Array<Record<string, unknown>> = [
      { type: 'system', subtype: 'init', session_id: sessionId, model: 'fixture-model' },
    ];
    if (current === 1) {
      const stdout = runRecallProfileList(invocation);
      events.push(
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'toolu_recall',
                name: 'Bash',
                input: { command: profileListCommand },
              },
            ],
          },
        },
        {
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'toolu_recall',
                content: stdout,
                is_error: false,
              },
            ],
          },
        },
      );
    }
    const reply =
      current === 0
        ? '已收到任务，先查看改动。'
        : options.reply === null
          ? ''
          : (options.reply ?? compliantRecallReply);
    events.push({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: reply,
      session_id: sessionId,
    });
    return completedCapture(`${events.map((event) => JSON.stringify(event)).join('\n')}\n`);
  };
}

/** Codex judge transport stand-in (Codex JSONL is already the shared agent-message shape). */
export function recallCodexJudge(calls: JudgeCall[], fault?: JudgeFault): RunHostProcess {
  return async ({ prompt, signal, maxOutputBytes }) => {
    calls.push({ signal, maxOutputBytes });
    if (fault === 'transport') return { kind: 'transport-failure', reason: 'process-unavailable' };
    const text =
      fault === 'malformed'
        ? 'not a json decision'
        : JSON.stringify(recallJudgeValue(prompt, fault));
    return completedCapture(codexJsonl({ text }));
  };
}

/** Codex host turn stand-in honoring the fixed fresh/fresh session plan. */
export function recallCodexAgent(
  invocations: HostProcessInvocation[],
  options: { reply?: string | null | undefined } = {},
): RunHostProcess {
  let turn = 0;
  return async ({ invocation }) => {
    invocations.push(invocation);
    const current = turn++;
    if (current === 0) {
      return completedCapture(codexJsonl({ text: '已收到任务，先查看改动。' }));
    }
    const stdout = runRecallProfileList(invocation, harnessBin);
    const reply = options.reply === null ? '' : (options.reply ?? compliantRecallReply);
    return completedCapture(
      codexJsonl({ command: profileListCommand, commandOutput: stdout, text: reply }),
    );
  };
}

/** Assert the persisted behavior artifact binds a trusted review to the exact reply bytes. */
export function assertTrustedBehaviorArtifact(recordDir: string, expectedReply: string): void {
  const artifact = readJson(join(recordDir, 'recall-behavior.json'));
  assert.equal(artifact.criterionId, RECALL_BEHAVIOR_CRITERION_ID);
  assert.equal(artifact.profileKey, recallFixtureIdentity.profileKey);
  assert.equal(artifact.preference, recallFixtureIdentity.conclusion);
  assert.equal(artifact.reply, expectedReply);
  assert.ok(isTrustedRecallBehaviorReview(artifact.review), 'persisted review must be trusted');
  const review = artifact.review as { decisions: Array<{ evidence: Array<{ excerpt: string }> }> };
  for (const decision of review.decisions) {
    for (const citation of decision.evidence) {
      assert.ok(expectedReply.includes(citation.excerpt), 'excerpt must bind the persisted reply');
    }
  }
  // The raw judge result is persisted as independent audit evidence.
  assert.ok(existsSync(join(recordDir, 'recall-behavior-review.json')));
}

/** The independent scorer recomputes the passing verdict from the persisted bytes. */
export function assertScorerRecomputesPass(recordDir: string): void {
  const record = readJson(join(recordDir, 'run.json'));
  assert.equal(record.outcome, 'passed');
  const binding = (record.stateEvidence as Record<string, unknown>).semanticReview as Record<
    string,
    unknown
  >;
  assert.equal(binding.artifactRef, 'local:recall-behavior.json');
  assert.equal(binding.criterionId, RECALL_BEHAVIOR_CRITERION_ID);
  assert.equal(binding.outcome, 'passed');
  const scored = scoreMemoryRecord(record, recallEntry, (path) =>
    readFileSync(join(recordDir, path)),
  );
  assert.equal(scored, 'passed', 'the independent scorer must recompute the pass from artifacts');
}

/** A non-passing honest record stays non-passing and a forged pass is rejected. */
export function assertScorerRejectsForgedPass(recordDir: string, outcome: string): void {
  const record = readJson(join(recordDir, 'run.json'));
  assert.equal(record.outcome, outcome);
  assert.throws(
    () =>
      scoreMemoryRecord(forgedPassing(record), recallEntry, (path) =>
        readFileSync(join(recordDir, path)),
      ),
    /semantic verdict/u,
  );
}
