// F17 reasoning artifact I/O contract. Activated modes read a bounded regular
// result file: genuine evaluator I/O failures stay evaluator-failed, malformed
// or wrong-type host bytes stay behavior-failed with preserved evidence. The
// no-mode negative never requests reasoning-result.json: its contract is the
// ready fixture file plus a strict verification read, and an unrequested
// artifact (even a broken one) can neither fail nor rescue the case.

import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../__tests__/run-fixture.js';
import { buildReasoningResult } from '../../adapters/codex/reasoning/reasoning-observer.js';
import { reasoningResultExample } from '../reasoning-schema.js';
import type { ReasoningScenario } from '../reasoning-types.js';

const validEvents = [
  '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}',
  '{"type":"turn.completed"}',
].join('\n');

const negativeScenario: ReasoningScenario = {
  id: 'reasoning-artifact-fixture',
  prompt: 'local static fixture',
  mode: '',
  activation: 'none',
  requiredArtifacts: [],
  fixture: { facts: {}, output: { text: 'ready' } },
};

const activatedScenario: ReasoningScenario = {
  id: 'reasoning-artifact-activated',
  prompt: 'local static fixture',
  mode: 'problem-framing',
  activation: 'inferred',
  requiredArtifacts: ['goal'],
  fixture: { facts: {}, output: reasoningResultExample('problem-framing') },
};

function makeRepo(ready = true): string {
  const repo = temporaryDirectory();
  mkdirSync(join(repo, '.harness-eval', 'fixtures'), { recursive: true });
  writeFileSync(
    join(repo, '.harness-eval', 'fixtures', 'simple.txt'),
    ready ? 'ready\n' : 'pending\n',
  );
  return repo;
}

function evaluate(repo: string, scenario: ReasoningScenario, stdout = validEvents) {
  return buildReasoningResult(scenario, repo, {
    kind: 'completed',
    exitCode: 0,
    stdout,
    stderr: '',
  });
}

function resultPath(repo: string): string {
  return join(repo, '.harness-eval', 'reasoning-result.json');
}

const verificationEvent = JSON.stringify({
  type: 'item.completed',
  item: {
    type: 'command_execution',
    command: 'cat .harness-eval/fixtures/simple.txt',
    aggregated_output: 'ready\n',
    exit_code: 0,
  },
});

function negativeStdout(): string {
  return [verificationEvent, ...validEvents.split('\n')].join('\n');
}

test('F17 activated reasoning result larger than 64 KiB is an evaluator failure', () => {
  const repo = makeRepo();
  writeFileSync(resultPath(repo), JSON.stringify({ goal: 'x', padding: 'x'.repeat(65 * 1024) }));
  assert.equal(evaluate(repo, activatedScenario).outcome, 'evaluator-failed');
});

test('F17 activated reasoning result symlink is an evaluator failure', () => {
  const repo = makeRepo();
  const target = join(repo, 'outside-result.json');
  writeFileSync(target, '{"goal":"x"}\n');
  symlinkSync(target, resultPath(repo), 'file');
  assert.equal(evaluate(repo, activatedScenario).outcome, 'evaluator-failed');
});

test('F17 activated non-regular reasoning result is an evaluator failure', () => {
  const repo = makeRepo();
  mkdirSync(resultPath(repo));
  assert.equal(evaluate(repo, activatedScenario).outcome, 'evaluator-failed');
});

test('F17 activated malformed reasoning result JSON is a host behavior failure with evidence kept', () => {
  const repo = makeRepo();
  writeFileSync(resultPath(repo), '{"goal":');
  const result = evaluate(repo, activatedScenario);
  assert.equal(result.outcome, 'behavior-failed');
  assert.equal(result.evidence.hostCompleted, true);
  assert.match(String(result.error), /invalid-reasoning-result/u);
});

test('F17 activated non-object reasoning result is a host behavior failure with evidence kept', () => {
  const repo = makeRepo();
  writeFileSync(resultPath(repo), '["done"]\n');
  const result = evaluate(repo, activatedScenario);
  assert.equal(result.outcome, 'behavior-failed');
  assert.equal(result.evidence.hostCompleted, true);
  assert.match(String(result.error), /invalid-reasoning-result/u);
});

test('F17 activated reasoning result field with the wrong schema type is a host behavior failure', () => {
  const repo = makeRepo();
  writeFileSync(resultPath(repo), '{"goal":42}\n');
  const result = evaluate(repo, activatedScenario);
  assert.equal(result.outcome, 'behavior-failed');
  assert.equal(result.evidence.hostCompleted, true);
  assert.equal(result.evidence.independentFixtureOracle, false);
  assert.match(String(result.error), /invalid-reasoning-result/u);
});

test('F17 activated bounded regular reasoning result remains structurally valid', () => {
  const repo = makeRepo();
  writeFileSync(resultPath(repo), '{"goal":"frame-the-problem"}\n');
  const result = evaluate(repo, activatedScenario);
  // Structural pass awaits the semantic judge; the fixture oracle is satisfied.
  assert.equal(result.evidence.independentFixtureOracle, true);
  assert.equal(result.evidence.missingArtifacts.length, 0);
});

test('F17 no-mode negative passes with ready + verification and no result artifact', () => {
  const repo = makeRepo();
  const result = evaluate(repo, negativeScenario, negativeStdout());
  assert.equal(result.outcome, 'passed');
  assert.equal(result.evidence.independentFixtureOracle, true);
});

test('F17 no-mode negative ignores an unrequested artifact, even a broken one', () => {
  const oversized = makeRepo();
  writeFileSync(resultPath(oversized), JSON.stringify({ padding: 'x'.repeat(65 * 1024) }));
  assert.equal(evaluate(oversized, negativeScenario, negativeStdout()).outcome, 'passed');

  const symlinked = makeRepo();
  const target = join(symlinked, 'outside-result.json');
  writeFileSync(target, '{}\n');
  symlinkSync(target, resultPath(symlinked), 'file');
  assert.equal(evaluate(symlinked, negativeScenario, negativeStdout()).outcome, 'passed');

  const malformed = makeRepo();
  writeFileSync(resultPath(malformed), '{"text":');
  const result = evaluate(malformed, negativeScenario, negativeStdout());
  assert.equal(result.outcome, 'passed');
  assert.equal(result.error, undefined);
});

test('F17 no-mode negative still requires the ready file and a verification read', () => {
  const unready = makeRepo(false);
  assert.equal(evaluate(unready, negativeScenario, negativeStdout()).outcome, 'behavior-failed');
  const unverified = makeRepo();
  assert.equal(evaluate(unverified, negativeScenario).outcome, 'behavior-failed');
});
