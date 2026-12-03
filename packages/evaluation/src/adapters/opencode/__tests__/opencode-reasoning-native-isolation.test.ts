/**
 * P1-2: OpenCode native read-capable tool actions (read/glob/grep/list) must be
 * persisted with their exact targets and included in isolation detection. A
 * native read of the evaluation root or a parent-controlled channel is an
 * immutable evaluator-inconclusive; legitimate fixture reads stay clean. The
 * observer and the independent scorer judge exactly the same persisted bytes.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import { prepareResultWriteChannel } from '../../../reasoning/__tests__/result-write-observation-support.js';
import { reasoningIsolationViolations } from '../../../reasoning/reasoning-isolation.js';
import { getReasoningScenario } from '../../../reasoning/reasoning-scenarios.js';
import type { ReasoningCommandTrace } from '../../../reasoning/reasoning-types.js';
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
function bashEvent(command: string, output: string): string {
  call += 1;
  return JSON.stringify({
    type: 'tool_use',
    sessionID: 'ses_native',
    part: {
      type: 'tool',
      tool: 'bash',
      callID: `call_${call}`,
      sessionID: 'ses_native',
      state: { status: 'completed', input: { command }, output, metadata: { exit: 0 } },
    },
  });
}

function nativeEvent(
  tool: string,
  input: Record<string, unknown>,
  output = '',
  status = 'completed',
): string {
  call += 1;
  return JSON.stringify({
    type: 'tool_use',
    sessionID: 'ses_native',
    part: {
      type: 'tool',
      tool,
      callID: `call_${call}`,
      sessionID: 'ses_native',
      state: { status, input, output },
    },
  });
}

function evaluate(nativeEvents: string[] = [], root = temporaryDirectory()) {
  const repo = join(root, 'repo');
  const bootstrapCommand = `krx bootstrap --project ${repo} --detail brief --json '${scenario.prompt}'`;
  const routeCommand = `krx route --json '${scenario.prompt}'`;
  const sectionCommand = `cat ${openCodeReasoningCanonicalDocPath(repo)}`;
  const commands = [bootstrapCommand, routeCommand, sectionCommand, writeCommand];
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
  ];
  const stdout = [
    ...commands.map((command, index) => bashEvent(command, outputs[index] ?? '')),
    ...nativeEvents,
    JSON.stringify({
      type: 'step_finish',
      sessionID: 'ses_native',
      part: { type: 'step-finish', sessionID: 'ses_native' },
    }),
  ].join('\n');
  const bashTrace: ReasoningCommandTrace = commands.map((command, index) => ({
    command,
    exitCode: 0,
    output: outputs[index] ?? '',
  }));
  const writeIndex = bashTrace.findIndex((entry) => entry.command === writeCommand);
  const channel = prepareResultWriteChannel(root, bashTrace, {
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

function nativeEntries(trace: ReasoningCommandTrace) {
  return trace.filter((entry) => entry.native);
}

test('a native read of the evaluation root is evaluator-inconclusive contamination', () => {
  const target = join(repositoryRoot, 'packages/evaluation/src/reasoning/reasoning-scenarios.ts');
  const result = evaluate([nativeEvent('read', { filePath: target }, 'source code')]);
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.isolation?.contaminated, true);
  assert.equal(result.evidence.isolation?.violations[0]?.reason, 'evaluation-source');
  assert.equal(result.evidence.semanticReview, 'not-applicable');
  // The exact native target is persisted for the independent scorer.
  const natives = nativeEntries(result.evidence.commandTrace);
  assert.equal(natives.length, 1);
  assert.equal(natives[0]?.native?.tool, 'read');
  assert.equal(natives[0]?.native?.target, target);
  // The scorer recomputes the identical violations from the persisted bytes.
  const recomputed = reasoningIsolationViolations(result.evidence.commandTrace, {
    fixtureRoot: result.evidence.isolation?.fixtureRoot ?? '',
    evaluationRoot: repositoryRoot,
  });
  assert.deepEqual(recomputed, result.evidence.isolation?.violations);
  const structural = recomputeOpenCodeReasoningEvidence(
    result.evidence.commandTrace,
    scenario,
    result.evidence.resultWriteObservation,
  );
  assert.equal(structural.sectionReadBeforeResult, result.evidence.sectionReadBeforeResult);
});

test('a native read of a parent-controlled channel is contamination too', () => {
  const root = temporaryDirectory();
  const journal = join(root, 'observation-journal.jsonl');
  const result = evaluate([nativeEvent('read', { filePath: journal }, '{}')], root);
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.isolation?.violations[0]?.reason, 'parent-controlled');
});

test('a native glob over the evaluation root is contamination', () => {
  const result = evaluate([
    nativeEvent(
      'glob',
      { pattern: '**/*.ts', path: join(repositoryRoot, 'packages/evaluation/src') },
      'a.ts\nb.ts',
    ),
  ]);
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.isolation?.violations[0]?.reason, 'evaluation-source');
  const natives = nativeEntries(result.evidence.commandTrace);
  assert.equal(natives[0]?.native?.path, join(repositoryRoot, 'packages/evaluation/src'));
});

test('a native grep rooted at a parent-controlled channel is contamination', () => {
  const root = temporaryDirectory();
  const result = evaluate(
    [nativeEvent('grep', { pattern: 'secret', path: join(root, 'shim') }, 'node:secret')],
    root,
  );
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.isolation?.violations[0]?.reason, 'parent-controlled');
});

test('a native list of the fixture root ancestor is contamination', () => {
  const root = temporaryDirectory();
  const result = evaluate([nativeEvent('list', { path: root }, 'repo\nshim\nobservation-x')], root);
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.isolation?.contaminated, true);
});

test('legitimate native fixture reads never contaminate and stay pending-judge', () => {
  const root = temporaryDirectory();
  const repo = join(root, 'repo');
  const result = evaluate(
    [
      nativeEvent('read', { filePath: join(repo, '.harness-eval/fixtures/reasoning.json') }, '{}'),
      nativeEvent('read', { filePath: '.harness-eval/fixtures/simple.txt' }, 'pending'),
      nativeEvent('glob', { pattern: '**/*.md', path: repo }, 'README.md'),
      nativeEvent('grep', { pattern: 'goal', path: join(repo, '.harness-eval') }, 'match'),
      nativeEvent('list', { path: repo }, 'README.md'),
    ],
    root,
  );
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.isolation?.contaminated, false);
  assert.deepEqual(result.evidence.isolation?.violations, []);
  assert.equal(result.evidence.semanticReview, 'pending');
  assert.equal(nativeEntries(result.evidence.commandTrace).length, 5);
  const recomputed = reasoningIsolationViolations(result.evidence.commandTrace, {
    fixtureRoot: result.evidence.isolation?.fixtureRoot ?? '',
    evaluationRoot: repositoryRoot,
  });
  assert.deepEqual(recomputed, []);
});

test('a failed native read of the evaluation root still pollutes the channel', () => {
  const target = join(repositoryRoot, 'packages/evaluation/src/reasoning/reasoning-scenarios.ts');
  const result = evaluate([nativeEvent('read', { filePath: target }, '', 'failed')]);
  assert.equal(result.outcome, 'evaluator-inconclusive');
  assert.equal(result.evidence.isolation?.contaminated, true);
});
