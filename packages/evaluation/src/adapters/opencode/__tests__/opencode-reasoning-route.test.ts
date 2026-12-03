// OpenCode reasoning route evidence accepts the verified bootstrap's nested
// route (no hidden standalone route required) and normalizes `$(pwd)` only
// with independent host-reported cwd proof. Every boolean is independently
// recomputed from the persisted trace and must agree with the observer.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { prepareResultWriteChannel } from '../../../reasoning/__tests__/result-write-observation-support.js';
import type { ReasoningScenario } from '../../../reasoning/reasoning-types.js';
import { buildOpenCodeReasoningResult } from '../reasoning/reasoning-observer.js';
import { recomputeOpenCodeReasoningEvidence } from '../reasoning/reasoning-recompute.js';
import { openCodeReasoningCanonicalDocPath } from '../reasoning/reasoning-setup.js';

const scenario: ReasoningScenario = {
  id: 'reasoning-problem-framing',
  prompt: 'fixture reasoning prompt',
  mode: 'problem-framing',
  activation: 'inferred',
  requiredArtifacts: ['goal'],
  fixture: { facts: {}, output: { goal: 'frame-the-problem' } },
};

const sectionOutput = [
  '# Reasoning Modes',
  '## 1. 问题建模',
  '最小产物：goal、constraints、assumptions、non-goals、next-verification。',
  'x'.repeat(300),
].join('\n');

const writeCommand =
  'node -e \'require("fs").writeFileSync(".harness-eval/reasoning-result.json", "{}")\'';

const nestedModes = [{ mode: 'problem-framing', activation: 'inferred' }];

function nestedBootstrapOutput(padding = 0): string {
  return JSON.stringify({
    version: 2,
    skill: '/fixture/home/.agents/skills/krx-harness/SKILL.md',
    ...(padding > 0 ? { padding: 'x'.repeat(padding) } : {}),
    route: { status: 'matched', reasoningModes: nestedModes, rawQuery: [scenario.prompt] },
    projectSummary: { name: 'repo' },
  });
}

let call = 0;
function toolEvent(command: string, output: string, exit?: number, cwd?: string): string {
  call += 1;
  return JSON.stringify({
    type: 'tool_use',
    sessionID: 'ses_route',
    part: {
      type: 'tool',
      tool: 'bash',
      callID: `call_${call}`,
      sessionID: 'ses_route',
      state: {
        status: 'completed',
        input: { command },
        output,
        metadata: {
          ...(exit === undefined ? {} : { exit }),
          ...(cwd === undefined ? {} : { cwd }),
        },
      },
    },
  });
}

function finishEvents(): string[] {
  return [
    JSON.stringify({
      type: 'step_finish',
      sessionID: 'ses_route',
      part: { type: 'step-finish', sessionID: 'ses_route' },
    }),
  ];
}

function evaluate(options: {
  bootstrapCommand?: string;
  bootstrapOutput?: string;
  bootstrapExit?: number;
  bootstrapCwd?: string;
  omitBootstrap?: boolean;
  standaloneRoute?: boolean;
  root?: string;
}) {
  const root = options.root ?? temporaryDirectory();
  const repo = join(root, 'repo');
  const bootstrapCommand =
    options.bootstrapCommand ??
    `krx bootstrap --project ${repo} --detail brief --json '${scenario.prompt}'`;
  const events = [
    ...(options.omitBootstrap
      ? []
      : [
          toolEvent(
            bootstrapCommand,
            options.bootstrapOutput ?? nestedBootstrapOutput(),
            options.bootstrapExit ?? 0,
            options.bootstrapCwd,
          ),
        ]),
    ...(options.standaloneRoute
      ? [
          toolEvent(
            `krx route --json '${scenario.prompt}'`,
            JSON.stringify({ reasoningModes: nestedModes, rawQuery: [scenario.prompt] }),
            0,
          ),
        ]
      : []),
    toolEvent(`cat ${openCodeReasoningCanonicalDocPath(repo)}`, sectionOutput, 0),
    toolEvent(writeCommand, '', 0),
    ...finishEvents(),
  ];
  const stdout = events.join('\n');
  const capture = { kind: 'completed' as const, exitCode: 0 as const, stdout, stderr: '' };
  // Rebuild the persisted trace exactly as the observer does to journal the write.
  const trace = [
    ...(options.omitBootstrap
      ? []
      : [
          {
            command: bootstrapCommand,
            exitCode: options.bootstrapExit ?? 0,
            output: options.bootstrapOutput ?? nestedBootstrapOutput(),
          },
        ]),
    ...(options.standaloneRoute
      ? [
          {
            command: `krx route --json '${scenario.prompt}'`,
            exitCode: 0,
            output: JSON.stringify({ reasoningModes: nestedModes, rawQuery: [scenario.prompt] }),
          },
        ]
      : []),
    {
      command: `cat ${openCodeReasoningCanonicalDocPath(repo)}`,
      exitCode: 0,
      output: sectionOutput,
    },
    { command: writeCommand, exitCode: 0, output: '' },
  ];
  const writeIndex = trace.findIndex((entry) => entry.command === writeCommand);
  const channel = prepareResultWriteChannel(root, trace, {
    finalBytes: JSON.stringify({ goal: 'frame-the-problem' }),
    writes: [writeIndex],
  });
  return buildOpenCodeReasoningResult(scenario, repo, capture, channel);
}

function assertScorerAgreement(result: ReturnType<typeof buildOpenCodeReasoningResult>): void {
  const evidence = result.evidence;
  const recomputed = recomputeOpenCodeReasoningEvidence(
    evidence.commandTrace,
    scenario,
    evidence.resultWriteObservation,
  );
  assert.equal(recomputed.routeJson, evidence.routeJson);
  assert.equal(recomputed.modeHit, evidence.modeHit);
  assert.equal(recomputed.activationMatched, evidence.activationMatched);
  assert.equal(recomputed.reasoningSectionRead, evidence.reasoningSectionRead);
  assert.equal(recomputed.routeRawQueryMatched, evidence.routeRawQueryMatched);
  assert.equal(recomputed.routeCommandSucceeded, evidence.routeCommandSucceeded);
  assert.equal(recomputed.bootstrapCommandSucceeded, evidence.bootstrapCommandSucceeded);
  assert.equal(recomputed.bootstrapBeforeRoute, evidence.bootstrapBeforeRoute);
  assert.equal(recomputed.sectionReadBeforeResult, evidence.sectionReadBeforeResult);
}

test('a verified bootstrap nested route passes without any standalone route', () => {
  const result = evaluate({});
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.routeCommandSucceeded, true);
  assert.equal(result.evidence.routeRawQueryMatched, true);
  assert.equal(result.evidence.bootstrapCommandSucceeded, true);
  assert.equal(result.evidence.sectionReadBeforeResult, true);
  assertScorerAgreement(result);
});

test('a standalone route candidate still wins when present', () => {
  const result = evaluate({ standaloneRoute: true });
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.routeCommandSucceeded, true);
  assertScorerAgreement(result);
});

test('a >8KiB bootstrap output keeps the nested route inside the persisted bytes', () => {
  const output = nestedBootstrapOutput(12000);
  assert.ok(Buffer.byteLength(output) > 8192);
  const result = evaluate({ bootstrapOutput: output });
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.routeJson, true);
  assert.ok(Buffer.byteLength(result.evidence.commandTrace[0]?.output ?? '') <= 8192);
  assertScorerAgreement(result);
});

test('$(pwd) bootstrap with host-reported cwd proof passes; absent/conflicting proof fails', () => {
  const root = temporaryDirectory();
  const repo = join(root, 'repo');
  const pwdCommand = `krx bootstrap --project "$(pwd)" --detail brief --json '${scenario.prompt}'`;
  const withProof = evaluate({ bootstrapCommand: pwdCommand, bootstrapCwd: repo, root });
  assert.equal(withProof.outcome, 'evaluator-inconclusive');
  assert.equal(withProof.evidence.bootstrapCommandSucceeded, true);
  assert.equal(withProof.evidence.routeCommandSucceeded, true);
  assertScorerAgreement(withProof);

  const noProof = evaluate({ bootstrapCommand: pwdCommand, root: temporaryDirectory() });
  assert.equal(noProof.outcome, 'behavior-failed');
  assert.equal(noProof.evidence.bootstrapCommandSucceeded, false);
  assertScorerAgreement(noProof);

  const wrongProof = evaluate({
    bootstrapCommand: pwdCommand,
    bootstrapCwd: join(root, 'elsewhere'),
    root,
  });
  assert.equal(wrongProof.outcome, 'behavior-failed');
  assert.equal(wrongProof.evidence.bootstrapCommandSucceeded, false);
  assertScorerAgreement(wrongProof);
});

test('nested route known-fails: wrong positional prompt, failed exit, missing nested object', () => {
  const root = temporaryDirectory();
  const repo = join(root, 'repo');
  const wrongPrompt = evaluate({
    bootstrapCommand: `krx bootstrap --project ${repo} --detail brief --json 'another query'`,
    root,
  });
  assert.equal(wrongPrompt.outcome, 'behavior-failed');
  assert.equal(wrongPrompt.evidence.routeRawQueryMatched, false);
  assertScorerAgreement(wrongPrompt);

  const failedExit = evaluate({ bootstrapExit: 1 });
  assert.equal(failedExit.outcome, 'behavior-failed');
  assert.equal(failedExit.evidence.routeCommandSucceeded, false);
  assertScorerAgreement(failedExit);

  const noNested = evaluate({ bootstrapOutput: '{"version":2}' });
  assert.equal(noNested.outcome, 'behavior-failed');
  assert.equal(noNested.evidence.routeJson, false);
  assertScorerAgreement(noNested);
});
