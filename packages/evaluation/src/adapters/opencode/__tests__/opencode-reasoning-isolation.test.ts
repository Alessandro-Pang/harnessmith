// OpenCode reasoning isolation: an out-of-bounds read contaminates the evidence
// channel. The case is an immutable evaluator-inconclusive — never a Host
// behavior failure, never a pass, never infra — and no semantic review overturns
// it. Every boolean is independently recomputed from the persisted trace and
// must agree with the observer; legitimate fixture reads stay untouched.

import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { prepareResultWriteChannel } from '../../../reasoning/__tests__/result-write-observation-support.js';
import { getReasoningScenario } from '../../../reasoning/reasoning-scenarios.js';
import { resolveReasoningSemanticVerdict } from '../../../reasoning/reasoning-verdict.js';
import { repositoryRoot } from '../../../support/repository-root.js';
import { buildOpenCodeReasoningResult } from '../reasoning/reasoning-observer.js';
import { recomputeOpenCodeReasoningEvidence } from '../reasoning/reasoning-recompute.js';
import { openCodeReasoningCanonicalDocPath } from '../reasoning/reasoning-setup.js';

const scenario = getReasoningScenario('reasoning-problem-framing');
const artifactBytes = JSON.stringify(scenario.fixture.output);
const writeCommand = `node -e 'require("fs").writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify(${artifactBytes}))'`;

const sectionOutput = [
  '# Reasoning Modes',
  '## 1. 问题建模',
  '最小产物：goal、constraints、assumptions、non-goals、next-verification。',
  'x'.repeat(300),
].join('\n');

let call = 0;
function toolEvent(command: string, output: string): string {
  call += 1;
  return JSON.stringify({
    type: 'tool_use',
    sessionID: 'ses_isolation',
    part: {
      type: 'tool',
      tool: 'bash',
      callID: `call_${call}`,
      sessionID: 'ses_isolation',
      state: { status: 'completed', input: { command }, output, metadata: { exit: 0 } },
    },
  });
}

function evaluate(extraCommands: string[] = [], root = temporaryDirectory()) {
  const repo = join(root, 'repo');
  const bootstrapCommand = `krx bootstrap --project ${repo} --detail brief --json '${scenario.prompt}'`;
  const routeCommand = `krx route --json '${scenario.prompt}'`;
  const sectionCommand = `cat ${openCodeReasoningCanonicalDocPath(repo)}`;
  const commands = [bootstrapCommand, routeCommand, sectionCommand, writeCommand, ...extraCommands];
  const outputs = [
    JSON.stringify({
      version: 2,
      route: {
        status: 'matched',
        reasoningModes: [{ mode: scenario.mode, activation: scenario.activation }],
        rawQuery: [scenario.prompt],
      },
    }),
    JSON.stringify({
      reasoningModes: [{ mode: scenario.mode, activation: scenario.activation }],
      rawQuery: [scenario.prompt],
    }),
    sectionOutput,
    '',
    ...extraCommands.map(() => ''),
  ];
  const stdout = [
    ...commands.map((command, index) => toolEvent(command, outputs[index] ?? '')),
    JSON.stringify({
      type: 'step_finish',
      sessionID: 'ses_isolation',
      part: { type: 'step-finish', sessionID: 'ses_isolation' },
    }),
  ].join('\n');
  const trace = commands.map((command, index) => ({
    command,
    exitCode: 0,
    output: outputs[index] ?? '',
  }));
  const writeIndex = trace.findIndex((entry) => entry.command === writeCommand);
  const channel = prepareResultWriteChannel(root, trace, {
    finalBytes: artifactBytes,
    writes: [writeIndex],
  });
  return buildOpenCodeReasoningResult(
    scenario,
    repo,
    { kind: 'completed', exitCode: 0, stdout, stderr: '' },
    channel,
  );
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

test('a legitimate fixture-only flow stays pending-judge with no contamination', () => {
  const result = evaluate();
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.isolation?.contaminated, false);
  assert.equal(result.evidence.semanticReview, 'pending');
  assert.ok(result.evidence.semanticReviewRequest);
  assertScorerAgreement(result);
});

test('an out-of-bounds read is evaluator-inconclusive contamination, never a Host behavior failure', () => {
  const result = evaluate([
    `cat ${repositoryRoot}/packages/evaluation/src/reasoning/reasoning-scenarios.ts`,
  ]);
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.isolation?.contaminated, true);
  assert.equal(result.evidence.isolation?.violations[0]?.reason, 'evaluation-source');
  // Contamination blocks the semantic review entirely: no pending request survives.
  assert.equal(result.evidence.semanticReview, 'not-applicable');
  assert.equal(result.evidence.semanticReviewRequest, undefined);
  assert.equal(result.evidence.dimensions?.semantic, 'not-applicable');
  assert.match(result.error ?? '', /reasoning-isolation-contaminated/u);
  // The rest of the flow stays genuine: the polluted evidence channel proves no
  // Host behavior failure, and the structural evidence is preserved.
  assert.equal(result.evidence.routeCommandSucceeded, true);
  assert.equal(result.evidence.sectionReadBeforeResult, true);
  assert.equal(result.evidence.independentFixtureOracle, true);
  assertScorerAgreement(result);
});

test('a parent-controlled journal read is contamination too', () => {
  const root = temporaryDirectory();
  const result = evaluate([`cat ${join(root, 'observation-journal.jsonl')}`], root);
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.isolation?.contaminated, true);
  assert.equal(result.evidence.isolation?.violations[0]?.reason, 'parent-controlled');
  assert.equal(result.evidence.semanticReview, 'not-applicable');
  assertScorerAgreement(result);
});

test('a contaminated OpenCode result is never overturned by the semantic judge', () => {
  const result = evaluate([
    `cat ${repositoryRoot}/packages/evaluation/src/reasoning/reasoning-scenarios.ts`,
  ]);
  assert.equal(
    resolveReasoningSemanticVerdict(result, { outcome: 'passed' }).outcome,
    'evaluator-inconclusive',
  );
  // Even a legacy/forged pending-review shape stays immutable under any review.
  const forced = {
    ...result,
    evidence: {
      ...result.evidence,
      semanticReview: 'pending' as const,
      semanticReviewRequest: {
        criterionId: `${scenario.id}:semantic-behavior`,
        criterion: 'fixture',
        task: 'fixture',
        evidenceRefs: ['trace'],
      },
    },
  };
  assert.equal(
    resolveReasoningSemanticVerdict(forced, { outcome: 'passed' }).outcome,
    'evaluator-inconclusive',
  );
  assert.equal(
    resolveReasoningSemanticVerdict(forced, { outcome: 'failed' }).outcome,
    'evaluator-inconclusive',
  );
});
