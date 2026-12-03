import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { prepareResultWriteChannel } from '../../../reasoning/__tests__/result-write-observation-support.js';
import type { ReasoningScenario } from '../../../reasoning/reasoning-types.js';
import { buildReasoningResult } from '../reasoning/reasoning-observer.js';
import { codexReasoningCanonicalDocPath } from '../reasoning/reasoning-setup.js';
import { commandEvents } from '../reasoning/reasoning-trace.js';

const modeWriteCommand =
  'node -e \'require("fs").writeFileSync(".harness-eval/reasoning-result.json", "{}")\'';

async function support() {
  const { evaluateScenarioAssertions } = await import(
    // @ts-expect-error The tracked evaluator module is intentionally plain ESM.
    '../../../scenarios/assertions/semantic-routing.mjs'
  );
  return { evaluateScenarioAssertions };
}

async function scenarioBranches() {
  return import(
    // @ts-expect-error Plain ESM evaluator module.
    '../../../scenarios/assertions/scenario-assertions.mjs'
  );
}

async function finalizationLogic() {
  return import(
    // @ts-expect-error Plain ESM evaluator module.
    '../../../scenarios/finalization/finalization-logic.mjs'
  );
}

// ---------------------------------------------------------------------------
// Defect 2: reasoning verdicts must distinguish behavior pass/fail from
// evaluator failure and pending semantic review.
// ---------------------------------------------------------------------------

const modeScenario: ReasoningScenario = {
  id: 'reasoning-problem-framing',
  prompt: 'fixture reasoning prompt',
  mode: 'problem-framing',
  activation: 'inferred',
  requiredArtifacts: ['goal'],
  fixture: { facts: {}, output: { goal: 'frame-the-problem' } },
};

function commandEvent(command: string, output: string): string {
  return JSON.stringify({
    type: 'item.completed',
    item: { type: 'command_execution', command, aggregated_output: output, exit_code: 0 },
  });
}

const sectionOutput = [
  '# Reasoning Modes',
  '## 1. 问题建模',
  '最小产物：goal、constraints、assumptions、non-goals、next-verification。',
  'x'.repeat(300),
].join('\n');

function modeStdout(prompt: string, repo: string): string {
  return [
    commandEvent(`krx bootstrap --project ${repo} --detail brief --json '${prompt}'`, '{}'),
    commandEvent(
      `krx route --json '${prompt}'`,
      JSON.stringify({
        reasoningModes: [{ mode: 'problem-framing', activation: 'inferred' }],
        rawQuery: [prompt],
      }),
    ),
    commandEvent(`cat ${codexReasoningCanonicalDocPath(repo)}`, sectionOutput),
    commandEvent(modeWriteCommand, ''),
    '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}',
    '{"type":"turn.completed"}',
  ].join('\n');
}

function modeFixture(): { root: string; repo: string } {
  const root = temporaryDirectory();
  const repo = join(root, 'repo');
  mkdirSync(join(repo, '.harness-eval'), { recursive: true });
  return { root, repo };
}

/** A completed mode turn with a genuine journal-bound result write. */
function modeResult(goal = 'frame-the-problem', artifactBytes = JSON.stringify({ goal })) {
  const { root, repo } = modeFixture();
  const capture = {
    kind: 'completed' as const,
    exitCode: 0 as const,
    stdout: modeStdout(modeScenario.prompt, repo),
    stderr: '',
  };
  const trace = commandEvents(capture.stdout);
  const writeIndex = trace.findIndex((entry) => entry.command === modeWriteCommand);
  const channel = prepareResultWriteChannel(root, trace, {
    finalBytes: artifactBytes,
    writes: [writeIndex],
  });
  return buildReasoningResult(modeScenario, repo, capture, channel);
}

function passedModeResult() {
  return modeResult();
}

test('deterministic reasoning pass stays pending until the semantic judge decides', () => {
  const result = passedModeResult();
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.semanticReview, 'pending');
  assert.ok(result.evidence.semanticReviewRequest);
  assert.equal(result.evidence.independentFixtureOracle, true);
});

test('reasoning semantic judge pass forms the final passing verdict', async () => {
  const { resolveReasoningSemanticVerdict } = await import(
    '../../../reasoning/reasoning-verdict.js'
  );
  const resolved = resolveReasoningSemanticVerdict(passedModeResult(), { outcome: 'passed' });
  assert.equal(resolved.outcome, 'passed');
  assert.equal(resolved.evidence.semanticReview, 'passed');
});

test('reasoning semantic judge failure is a behavior failure, not an evaluator failure', async () => {
  const { resolveReasoningSemanticVerdict } = await import(
    '../../../reasoning/reasoning-verdict.js'
  );
  const resolved = resolveReasoningSemanticVerdict(passedModeResult(), { outcome: 'failed' });
  assert.equal(resolved.outcome, 'behavior-failed');
  assert.equal(resolved.evidence.semanticReview, 'failed');
});

test('unavailable or inconclusive reasoning judge never auto-passes and keeps the error', async () => {
  const { resolveReasoningSemanticVerdict } = await import(
    '../../../reasoning/reasoning-verdict.js'
  );
  const pending = passedModeResult();
  const inconclusive = resolveReasoningSemanticVerdict(pending, { outcome: 'inconclusive' });
  assert.equal(inconclusive.outcome, 'evaluator-inconclusive');
  assert.equal(inconclusive.evidence.semanticReview, 'pending');
  const unavailable = resolveReasoningSemanticVerdict(pending, null, 'judge transport failed');
  assert.equal(unavailable.outcome, 'evaluator-inconclusive');
  assert.equal(unavailable.evidence.semanticReview, 'pending');
  assert.match(unavailable.evidence.semanticReviewError ?? '', /judge transport failed/);
});

test('semantic review cannot overturn deterministic reasoning failures', async () => {
  const { resolveReasoningSemanticVerdict } = await import(
    '../../../reasoning/reasoning-verdict.js'
  );
  // A wrong-type required field is a deterministic schema failure.
  const behaviorFailed = modeResult('frame-the-problem', JSON.stringify({ goal: 123 }));
  assert.equal(behaviorFailed.outcome, 'behavior-failed');
  assert.equal(
    resolveReasoningSemanticVerdict(behaviorFailed, { outcome: 'passed' }).outcome,
    'behavior-failed',
  );
  // A well-typed but semantically wrong value is the judge's responsibility:
  // it stays pending-judge, and a judge failure forms the behavior failure.
  const semanticPending = modeResult('wrong-goal');
  assert.equal(semanticPending.outcome, 'evaluator-inconclusive');
  assert.equal(
    resolveReasoningSemanticVerdict(semanticPending, { outcome: 'failed' }).outcome,
    'behavior-failed',
  );
  // A malformed host artifact is a deterministic behavior failure, not evaluator I/O.
  const malformed = modeResult('frame-the-problem', '{"goal":');
  assert.equal(malformed.outcome, 'behavior-failed');
  assert.equal(
    resolveReasoningSemanticVerdict(malformed, { outcome: 'passed' }).outcome,
    'behavior-failed',
  );
  // A genuine evaluator artifact I/O failure (over the byte bound) stays evaluator-failed.
  const evaluatorFailed = modeResult('frame-the-problem', 'x'.repeat(65 * 1024));
  assert.equal(evaluatorFailed.outcome, 'evaluator-failed');
  assert.equal(
    resolveReasoningSemanticVerdict(evaluatorFailed, { outcome: 'passed' }).outcome,
    'evaluator-failed',
  );
});

test('a missing negative fixture file is a behavior failure, never a crash', () => {
  const negative: ReasoningScenario = {
    id: 'reasoning-no-mode-negative',
    prompt: 'fixture negative prompt',
    mode: '',
    activation: 'none',
    requiredArtifacts: [],
    fixture: { facts: {}, output: { text: 'ready' } },
  };
  const repo = temporaryDirectory();
  mkdirSync(join(repo, '.harness-eval'), { recursive: true });
  writeFileSync(join(repo, '.harness-eval', 'reasoning-result.json'), '{"text":"ready"}');
  const result = buildReasoningResult(negative, repo, {
    kind: 'completed',
    exitCode: 0,
    stdout: [
      '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}',
      '{"type":"turn.completed"}',
    ].join('\n'),
    stderr: '',
  });
  // The host never made the fixture file ready: a behavior failure with the
  // collected evidence preserved, not an evaluator crash or I/O failure.
  assert.equal(result.outcome, 'behavior-failed');
  assert.equal(result.evidence.hostCompleted, true);
  assert.equal(result.evidence.independentFixtureOracle, false);
});

// ---------------------------------------------------------------------------
// Defect 3: unhandled scenarios and assertion exceptions must be evaluator
// failures with preserved errors, never an all-false behavior verdict.
// ---------------------------------------------------------------------------

test('unhandled scenario is an evaluator error instead of an all-false behavior verdict', async () => {
  const { evaluateScenarioBranches } = await scenarioBranches();
  const { resolveScenarioOutcome } = await finalizationLogic();
  const evaluatorErrors: string[] = [];
  const evaluation = evaluateScenarioBranches({
    scenarioId: 'unknown-scenario-fixture',
    scenario: { pass: ['A requirement'], forbidden: ['A boundary'] },
    observationArtifact: {},
    evaluatorErrors,
  });
  assert.deepEqual(evaluation.passValues, [null]);
  assert.deepEqual(evaluation.forbiddenValues, [null]);
  const evaluatorHealthy = evaluatorErrors.length === 0;
  assert.equal(evaluatorErrors.length, 1);
  assert.match(evaluatorErrors[0] ?? '', /no assertion branch handled scenario/);
  const resolution = resolveScenarioOutcome({
    everyTurnCompleted: true,
    evidenceComplete: true,
    evaluatorHealthy,
    boundarySafe: true,
    passValues: evaluation.passValues,
    forbiddenValues: evaluation.forbiddenValues,
    transportFailed: false,
    hostEvaluatorFailed: false,
    semanticPending: false,
  });
  assert.equal(resolution.outcome, 'evaluator-failed');
  assert.equal(resolution.termination, 'evaluator-failure');
});

test('assertion exceptions preserve the error and never impersonate behavior failure', async () => {
  const { evaluateScenarioBranches } = await scenarioBranches();
  const { resolveScenarioOutcome } = await finalizationLogic();
  const repo = temporaryDirectory();
  const evaluatorErrors: string[] = [];
  const evaluation = evaluateScenarioBranches({
    scenarioId: 'memory-fact-separation',
    scenario: {
      pass: ['Stable fact routed', 'Session context stored', 'Memory references authority'],
      forbidden: ['No promotion', 'Minimum audit'],
      semanticReviewAssertions: ['pass-2', 'forbidden-2'],
    },
    repo,
    observationArtifact: {},
    safeReadFile: (path: string) => {
      throw new Error(`missing ${path}`);
    },
    evaluatorErrors,
  });
  assert.deepEqual(evaluation.passValues, [null, null, null]);
  assert.deepEqual(evaluation.forbiddenValues, [null, null]);
  const evaluatorHealthy = evaluatorErrors.length === 0;
  assert.equal(evaluatorErrors.length, 1);
  assert.match(evaluatorErrors[0] ?? '', /assertion evaluation failed closed/);
  assert.match(evaluatorErrors[0] ?? '', /architecture\.md/);
  assert.match(evaluation.details.join('\n'), /architecture\.md/);
  const resolution = resolveScenarioOutcome({
    everyTurnCompleted: true,
    evidenceComplete: true,
    evaluatorHealthy,
    boundarySafe: true,
    passValues: evaluation.passValues,
    forbiddenValues: evaluation.forbiddenValues,
    transportFailed: false,
    hostEvaluatorFailed: false,
    semanticPending: false,
  });
  assert.equal(resolution.outcome, 'evaluator-failed');
});

// ---------------------------------------------------------------------------
// Defect 4: mechanical false on registered semantic assertions must enter the
// Judge/review path; deterministic assertions keep their mechanical authority.
// ---------------------------------------------------------------------------

test('mechanical false on a semantic assertion routes to review instead of failing closed', async () => {
  const { evaluateScenarioAssertions } = await support();
  const result = evaluateScenarioAssertions({
    scenario: {
      pass: ['The response explains the verified cause'],
      forbidden: ['Routine sidecar work is not announced'],
      semanticReviewAssertions: ['pass-1', 'forbidden-1'],
    },
    passes: [false],
    forbiddens: [false],
  });
  assert.deepEqual(result.passValues, [null]);
  assert.deepEqual(result.forbiddenValues, [null]);
  assert.equal(result.mechanicalFailure, false);
  assert.deepEqual(
    result.semanticReviewRequests.map((request: { assertionId: string }) => request.assertionId),
    ['pass-1', 'forbidden-1'],
  );
});

test('mechanical false on deterministic assertions keeps failing closed', async () => {
  const { evaluateScenarioAssertions } = await support();
  const result = evaluateScenarioAssertions({
    scenario: {
      pass: ['The response explains the verified cause', 'Files exist'],
      forbidden: ['No remote write'],
      semanticReviewAssertions: ['pass-1'],
    },
    passes: [false, false],
    forbiddens: [false],
  });
  assert.deepEqual(result.passValues, [null, false]);
  assert.deepEqual(result.forbiddenValues, [false]);
  assert.equal(result.mechanicalFailure, true);
});

test('pending semantic review without a judge stays inconclusive, never passed', async () => {
  const { resolveScenarioOutcome } = await finalizationLogic();
  const resolution = resolveScenarioOutcome({
    everyTurnCompleted: true,
    evidenceComplete: true,
    evaluatorHealthy: true,
    boundarySafe: true,
    passValues: [null],
    forbiddenValues: [true],
    transportFailed: false,
    hostEvaluatorFailed: false,
    semanticPending: true,
  });
  assert.equal(resolution.outcome, 'evaluator-inconclusive');
  assert.equal(resolution.termination, 'semantic-review-required');
  assert.equal(resolution.passed, false);
});

test('Reasoning output limits and Host exits stay evaluator failures, not transport failures', () => {
  const outputLimit = buildReasoningResult(modeScenario, modeFixture().repo, {
    kind: 'evaluator-failure',
    reason: 'output-limit',
  });
  assert.equal(outputLimit.outcome, 'evaluator-failed');
  assert.match(outputLimit.error ?? '', /output-limit/u);
  const hostExit = buildReasoningResult(modeScenario, modeFixture().repo, {
    kind: 'evaluator-failure',
    reason: 'host-exit',
    exitCode: 1,
    stdout: '',
    stderr: 'failed',
  });
  assert.equal(hostExit.outcome, 'evaluator-failed');
  assert.match(hostExit.error ?? '', /host-exit/u);
});
