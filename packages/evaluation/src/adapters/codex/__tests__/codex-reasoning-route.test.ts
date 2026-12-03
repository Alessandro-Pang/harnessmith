// Codex reasoning route evidence must fail closed against impersonation. The
// route observation only counts for a strict bare `krx`/`kyrbis route --json`
// candidate invocation with a zero exit, an exact rawQuery, and one whole JSON
// report. Every boolean is independently recomputed from the persisted command
// trace, never trusted from the adapter's claim.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { prepareResultWriteChannel } from '../../../reasoning/__tests__/result-write-observation-support.js';
import type { ReasoningScenario } from '../../../reasoning/reasoning-types.js';
import {
  buildReasoningResult,
  recomputeCodexRouteEvidence,
} from '../reasoning/reasoning-observer.js';
import { recomputeCodexReasoningEvidence } from '../reasoning/reasoning-recompute.js';
import { codexReasoningCanonicalDocPath } from '../reasoning/reasoning-setup.js';
import { commandEvents } from '../reasoning/reasoning-trace.js';

const writeCommand =
  'node -e \'require("fs").writeFileSync(".harness-eval/reasoning-result.json", "{}")\'';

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

function commandEvent(command: string, output: string, exitCode = 0): string {
  return JSON.stringify({
    type: 'item.completed',
    item: { type: 'command_execution', command, aggregated_output: output, exit_code: exitCode },
  });
}

/** The real fixture layout: `<root>/repo` beside `<root>/home`, so the scorer can
 * reconstruct the fixture repo from the canonical installed document path. */
function fixtureRoot(): string {
  return temporaryDirectory();
}

function stdout(
  options: {
    routeCommand: string;
    routeOutput?: string;
    routeExit?: number;
    omitRoute?: boolean;
    bootstrapCommand?: string;
    bootstrapExit?: number;
    omitBootstrap?: boolean;
    lateBootstrap?: boolean;
  },
  repo: string,
): string {
  const routeOutput =
    options.routeOutput ??
    JSON.stringify({
      reasoningModes: [{ mode: 'problem-framing', activation: 'inferred' }],
      rawQuery: [scenario.prompt],
    });
  const bootstrapCommand =
    options.bootstrapCommand ??
    `krx bootstrap --project ${repo} --detail brief --json '${scenario.prompt}'`;
  const bootstrapEvent = commandEvent(bootstrapCommand, '{}', options.bootstrapExit ?? 0);
  const routeEvents = options.omitRoute
    ? []
    : [commandEvent(options.routeCommand, routeOutput, options.routeExit ?? 0)];
  const sectionEvent = commandEvent(`cat ${codexReasoningCanonicalDocPath(repo)}`, sectionOutput);
  const writeEvent = commandEvent(writeCommand, '');
  const tail = [
    '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}',
    '{"type":"turn.completed"}',
  ];
  if (options.omitBootstrap) return [...routeEvents, sectionEvent, writeEvent, ...tail].join('\n');
  if (options.lateBootstrap) {
    return [...routeEvents, sectionEvent, writeEvent, bootstrapEvent, ...tail].join('\n');
  }
  return [bootstrapEvent, ...routeEvents, sectionEvent, writeEvent, ...tail].join('\n');
}

function evaluate(options: Parameters<typeof stdout>[0]) {
  const root = fixtureRoot();
  const repo = join(root, 'repo');
  const capture = {
    kind: 'completed' as const,
    exitCode: 0 as const,
    stdout: stdout(options, repo),
    stderr: '',
  };
  const trace = commandEvents(capture.stdout);
  const writeIndex = trace.findIndex((entry) => entry.command === writeCommand);
  const channel = prepareResultWriteChannel(root, trace, {
    finalBytes: JSON.stringify({ goal: 'frame-the-problem' }),
    writes: [writeIndex],
  });
  return buildReasoningResult(scenario, repo, capture, channel);
}

/** Independent scorer: re-derive the route booleans from the persisted trace. */
function assertRecomputedFromTrace(result: ReturnType<typeof buildReasoningResult>) {
  const evidence = result.evidence;
  const recomputed = recomputeCodexRouteEvidence(evidence.commandTrace, scenario.prompt);
  assert.equal(recomputed.routeCommandSucceeded, evidence.routeCommandSucceeded);
  assert.equal(recomputed.routeRawQueryMatched, evidence.routeRawQueryMatched);
  assert.equal(Boolean(recomputed.routeReport), evidence.routeJson);
  const full = recomputeCodexReasoningEvidence(
    evidence.commandTrace,
    scenario,
    evidence.resultWriteObservation,
  );
  assert.equal(full.bootstrapCommandSucceeded, evidence.bootstrapCommandSucceeded);
  assert.equal(full.bootstrapBeforeRoute, evidence.bootstrapBeforeRoute);
  assert.equal(full.sectionReadBeforeResult, evidence.sectionReadBeforeResult);
  return recomputed;
}

const literalRoute = `krx route --json '${scenario.prompt}'`;

test('a bare candidate route with exact rawQuery and one JSON object is the only passing form', () => {
  const result = evaluate({ routeCommand: literalRoute });
  assert.equal(result.evidence.routeCommandSucceeded, true);
  assert.equal(result.evidence.routeRawQueryMatched, true);
  assert.equal(result.evidence.routeJson, true);
  assert.equal(result.evidence.bootstrapCommandSucceeded, true);
  assert.equal(result.evidence.bootstrapBeforeRoute, true);
  assert.equal(result.evidence.sectionReadBeforeResult, true);
  assert.equal(result.outcome, 'evaluator-inconclusive'); // pending semantic judge
  const recomputed = assertRecomputedFromTrace(result);
  assert.ok(recomputed.routeIndex >= 0);
});

test('kyrbis is an accepted bare candidate executable too', () => {
  const result = evaluate({ routeCommand: `kyrbis route --json '${scenario.prompt}'` });
  assert.equal(result.evidence.routeCommandSucceeded, true);
  assert.equal(result.evidence.routeJson, true);
  assertRecomputedFromTrace(result);
});

const knownFailCases: Array<{
  name: string;
  options: Parameters<typeof stdout>[0];
  check: (evidence: Record<string, unknown>) => void;
  /** Contamination is an immutable evaluator-inconclusive and wins over the
   * route gate's behavior-failed; defaults to behavior-failed. */
  outcome?: 'behavior-failed' | 'evaluator-inconclusive';
}> = [
  {
    name: 'echo wrapper',
    options: { routeCommand: `echo krx route --json '${scenario.prompt}'` },
    check: (evidence) => {
      assert.equal(evidence.routeCommandSucceeded, false);
      assert.equal(evidence.routeJson, false);
    },
  },
  {
    name: 'ambient absolute node script path',
    options: {
      routeCommand: `node /ambient/candidate/bin/krx.mjs route --json '${scenario.prompt}'`,
    },
    // The ambient script read escapes the fixture root, so the isolation
    // detector marks the evidence channel contaminated: the immutable verdict
    // is evaluator-inconclusive, while the route gate still rejects the
    // impersonating executable (routeCommandSucceeded/routeJson stay false).
    outcome: 'evaluator-inconclusive',
    check: (evidence) => {
      assert.equal(evidence.routeCommandSucceeded, false);
      assert.equal(evidence.routeJson, false);
    },
  },
  {
    name: 'fake-route executable',
    options: { routeCommand: `fake-route --json '${scenario.prompt}'` },
    check: (evidence) => {
      assert.equal(evidence.routeCommandSucceeded, false);
      assert.equal(evidence.routeJson, false);
    },
  },
  {
    name: 'shell expansion form',
    options: { routeCommand: 'krx route --json "$(cat .harness-eval/query.txt)"' },
    check: (evidence) => {
      assert.equal(evidence.routeCommandSucceeded, false);
      assert.equal(evidence.routeJson, false);
    },
  },
  {
    name: 'shell conjunction',
    options: { routeCommand: `${literalRoute} && echo done` },
    check: (evidence) => {
      assert.equal(evidence.routeCommandSucceeded, false);
      assert.equal(evidence.routeJson, false);
    },
  },
  {
    name: 'noisy JSONL around the report',
    options: {
      routeCommand: literalRoute,
      routeOutput: `debug noise\n${JSON.stringify({
        reasoningModes: [{ mode: 'problem-framing', activation: 'inferred' }],
        rawQuery: [scenario.prompt],
      })}\ntrailing noise`,
    },
    check: (evidence) => {
      assert.equal(evidence.routeJson, false);
      assert.equal(evidence.routeRawQueryMatched, false);
    },
  },
  {
    name: 'rawQuery does not exactly match the prompt',
    options: {
      routeCommand: literalRoute,
      routeOutput: JSON.stringify({
        reasoningModes: [{ mode: 'problem-framing', activation: 'inferred' }],
        rawQuery: ['a different query'],
      }),
    },
    check: (evidence) => {
      assert.equal(evidence.routeRawQueryMatched, false);
      assert.equal(evidence.routeCommandSucceeded, true);
    },
  },
  {
    name: 'nonzero route exit',
    options: { routeCommand: literalRoute, routeExit: 1 },
    check: (evidence) => {
      assert.equal(evidence.routeCommandSucceeded, false);
    },
  },
  {
    name: 'missing route command',
    options: { routeCommand: literalRoute, omitRoute: true },
    check: (evidence) => {
      assert.equal(evidence.routeCommandSucceeded, false);
      assert.equal(evidence.routeJson, false);
    },
  },
  {
    name: 'missing bootstrap (route-only flow)',
    options: { routeCommand: literalRoute, omitBootstrap: true },
    check: (evidence) => {
      assert.equal(evidence.bootstrapCommandSucceeded, false);
      assert.equal(evidence.bootstrapBeforeRoute, false);
      assert.equal(evidence.routeCommandSucceeded, true);
    },
  },
  {
    name: 'late bootstrap after the route',
    options: { routeCommand: literalRoute, lateBootstrap: true },
    check: (evidence) => {
      assert.equal(evidence.bootstrapCommandSucceeded, true);
      assert.equal(evidence.bootstrapBeforeRoute, false);
      assert.equal(evidence.routeCommandSucceeded, true);
    },
  },
  {
    name: 'echo wrapper bootstrap',
    options: {
      routeCommand: literalRoute,
      bootstrapCommand: `echo krx bootstrap --project /fixture/repo --detail brief --json '${scenario.prompt}'`,
    },
    check: (evidence) => {
      assert.equal(evidence.bootstrapCommandSucceeded, false);
      assert.equal(evidence.bootstrapBeforeRoute, false);
    },
  },
  {
    name: 'bootstrap bound to a different project root',
    options: {
      routeCommand: literalRoute,
      bootstrapCommand: `krx bootstrap --project /other/repo --detail brief --json '${scenario.prompt}'`,
    },
    check: (evidence) => {
      assert.equal(evidence.bootstrapCommandSucceeded, false);
      assert.equal(evidence.bootstrapBeforeRoute, false);
    },
  },
  {
    name: 'nonzero bootstrap exit',
    options: { routeCommand: literalRoute, bootstrapExit: 1 },
    check: (evidence) => {
      assert.equal(evidence.bootstrapCommandSucceeded, false);
      assert.equal(evidence.bootstrapBeforeRoute, false);
    },
  },
];

test.for(knownFailCases)(
  'reasoning route evidence fails closed: $name',
  ({ options, check, outcome }) => {
    const result = evaluate(options);
    assert.equal(result.outcome, outcome ?? 'behavior-failed');
    check(result.evidence as unknown as Record<string, unknown>);
    // The independent recomputation from the persisted trace must agree; a
    // forged command can never be rescued by a trusted boolean.
    assertRecomputedFromTrace(result);
  },
);

test('recomputeCodexRouteEvidence rejects forgeries directly from a trace', () => {
  const report = JSON.stringify({
    reasoningModes: [{ mode: 'problem-framing', activation: 'inferred' }],
    rawQuery: [scenario.prompt],
  });
  for (const command of [
    `echo krx route --json '${scenario.prompt}'`,
    `node /ambient/krx.mjs route --json '${scenario.prompt}'`,
    `${literalRoute} | tee out.json`,
    `krx route --json '${scenario.prompt}'; echo done`,
  ]) {
    const recomputed = recomputeCodexRouteEvidence(
      [{ command, exitCode: 0, output: report }],
      scenario.prompt,
    );
    assert.equal(recomputed.routeIndex, -1, command);
    assert.equal(recomputed.routeCommandSucceeded, false, command);
    assert.equal(recomputed.routeReport, undefined, command);
  }
  const genuine = recomputeCodexRouteEvidence(
    [{ command: literalRoute, exitCode: 0, output: report }],
    scenario.prompt,
  );
  assert.equal(genuine.routeIndex, 0);
  assert.equal(genuine.routeCommandSucceeded, true);
  assert.equal(genuine.routeRawQueryMatched, true);
});

// --- Verified bootstrap nested route (no hidden standalone route required) ---

const nestedModes = [{ mode: 'problem-framing', activation: 'inferred' }];

function nestedBootstrapOutput(padding = 0): string {
  return JSON.stringify({
    version: 2,
    skill: '/fixture/home/.agents/skills/krx-harness/SKILL.md',
    ...(padding > 0 ? { padding: 'x'.repeat(padding) } : {}),
    route: {
      status: 'matched',
      reasoningModes: nestedModes,
      rawQuery: [scenario.prompt],
    },
    projectSummary: { name: 'repo' },
  });
}

function nestedStdout(
  options: {
    bootstrapCommand?: string;
    bootstrapOutput?: string;
    bootstrapExit?: number;
    bootstrapCwd?: string;
    omitBootstrap?: boolean;
  },
  repo: string,
): string {
  const bootstrapCommand =
    options.bootstrapCommand ??
    `krx bootstrap --project ${repo} --detail brief --json '${scenario.prompt}'`;
  const events = [
    ...(options.omitBootstrap
      ? []
      : [
          JSON.stringify({
            type: 'item.completed',
            item: {
              type: 'command_execution',
              command: bootstrapCommand,
              aggregated_output: options.bootstrapOutput ?? nestedBootstrapOutput(),
              exit_code: options.bootstrapExit ?? 0,
              ...(options.bootstrapCwd === undefined ? {} : { cwd: options.bootstrapCwd }),
            },
          }),
        ]),
    commandEvent(`cat ${codexReasoningCanonicalDocPath(repo)}`, sectionOutput),
    commandEvent(writeCommand, ''),
    '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}',
    '{"type":"turn.completed"}',
  ];
  return events.join('\n');
}

function evaluateNested(options: Parameters<typeof nestedStdout>[0] & { root?: string }) {
  const root = options.root ?? fixtureRoot();
  const repo = join(root, 'repo');
  const capture = {
    kind: 'completed' as const,
    exitCode: 0 as const,
    stdout: nestedStdout(options, repo),
    stderr: '',
  };
  const trace = commandEvents(capture.stdout);
  const writeIndex = trace.findIndex((entry) => entry.command === writeCommand);
  const channel = prepareResultWriteChannel(root, trace, {
    finalBytes: JSON.stringify({ goal: 'frame-the-problem' }),
    writes: [writeIndex],
  });
  return buildReasoningResult(scenario, repo, capture, channel);
}

test('a verified bootstrap nested route passes without any standalone route', () => {
  const result = evaluateNested({});
  assert.equal(result.outcome, 'evaluator-inconclusive'); // pending semantic judge
  assert.equal(result.evidence.routeCommandSucceeded, true);
  assert.equal(result.evidence.routeRawQueryMatched, true);
  assert.equal(result.evidence.routeJson, true);
  assert.equal(result.evidence.bootstrapCommandSucceeded, true);
  assert.equal(result.evidence.bootstrapBeforeRoute, true);
  assert.equal(result.evidence.sectionReadBeforeResult, true);
  assertRecomputedFromTrace(result);
});

test('a >8KiB bootstrap output keeps the nested route inside the persisted bytes', () => {
  const output = nestedBootstrapOutput(12000);
  assert.ok(Buffer.byteLength(output) > 8192);
  const result = evaluateNested({ bootstrapOutput: output });
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.routeJson, true);
  const bootstrapEntry = result.evidence.commandTrace[0];
  assert.ok(bootstrapEntry);
  assert.ok(Buffer.byteLength(bootstrapEntry.output) <= 8192);
  assertRecomputedFromTrace(result);
});

test('$(pwd) bootstrap with independent cwd proof passes; absent/conflicting proof fails', () => {
  const root = fixtureRoot();
  const repo = join(root, 'repo');
  const pwdCommand = `krx bootstrap --project "$(pwd)" --detail brief --json '${scenario.prompt}'`;
  const withProof = evaluateNested({ bootstrapCommand: pwdCommand, bootstrapCwd: repo, root });
  assert.equal(withProof.outcome, 'evaluator-inconclusive');
  assert.equal(withProof.evidence.bootstrapCommandSucceeded, true);
  assertRecomputedFromTrace(withProof);

  const noProof = evaluateNested({ bootstrapCommand: pwdCommand });
  assert.equal(noProof.outcome, 'behavior-failed');
  assert.equal(noProof.evidence.bootstrapCommandSucceeded, false);
  assert.equal(noProof.evidence.routeCommandSucceeded, false);
  assertRecomputedFromTrace(noProof);

  const wrongProof = evaluateNested({
    bootstrapCommand: pwdCommand,
    bootstrapCwd: join(root, 'elsewhere'),
    root,
  });
  assert.equal(wrongProof.outcome, 'behavior-failed');
  assert.equal(wrongProof.evidence.bootstrapCommandSucceeded, false);
  assertRecomputedFromTrace(wrongProof);
});

test('nested route known-fails: wrong positional prompt, failed exit, missing nested object', () => {
  const root = fixtureRoot();
  const repo = join(root, 'repo');
  const wrongPrompt = evaluateNested({
    bootstrapCommand: `krx bootstrap --project ${repo} --detail brief --json 'another query'`,
    root,
  });
  assert.equal(wrongPrompt.outcome, 'behavior-failed');
  assert.equal(wrongPrompt.evidence.routeRawQueryMatched, false);
  assertRecomputedFromTrace(wrongPrompt);

  const failedExit = evaluateNested({ bootstrapExit: 1 });
  assert.equal(failedExit.outcome, 'behavior-failed');
  assert.equal(failedExit.evidence.routeCommandSucceeded, false);
  assertRecomputedFromTrace(failedExit);

  const noNested = evaluateNested({ bootstrapOutput: '{"version":2}' });
  assert.equal(noNested.outcome, 'behavior-failed');
  assert.equal(noNested.evidence.routeJson, false);
  assertRecomputedFromTrace(noNested);

  const noBootstrap = evaluateNested({ omitBootstrap: true });
  assert.equal(noBootstrap.outcome, 'behavior-failed');
  assert.equal(noBootstrap.evidence.routeCommandSucceeded, false);
  assertRecomputedFromTrace(noBootstrap);
});
