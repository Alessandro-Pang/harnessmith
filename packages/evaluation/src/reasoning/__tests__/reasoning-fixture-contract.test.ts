// The reasoning fixture contract is public and kebab-case end to end: scenario
// facts/output, the published per-mode schema, the documentation example, and
// the prompt guidance all agree. The deterministic oracle keeps
// required/nonempty/type only — never hidden exact semantic values.

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../__tests__/run-fixture.js';
import { readReasoningResultArtifact } from '../reasoning-artifact.js';
import { checkReasoningFixtureOracle } from '../reasoning-fixture-oracle.js';
import { getReasoningScenario, reasoningScenarioManifest } from '../reasoning-scenarios.js';
import { reasoningResultExample } from '../reasoning-schema.js';
import type { ReasoningCommandTrace, ReasoningScenario } from '../reasoning-types.js';

const kebabCase = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const activated = reasoningScenarioManifest.filter((entry) => entry.mode !== null);

test('every scenario fixture uses kebab-case facts and the published public example', () => {
  for (const { id, mode } of activated) {
    const scenario = getReasoningScenario(id);
    for (const key of Object.keys(scenario.fixture.facts)) {
      assert.match(key, kebabCase, `${id}: fact ${key}`);
    }
    for (const key of Object.keys(scenario.fixture.output)) {
      assert.match(key, kebabCase, `${id}: output ${key}`);
    }
    assert.deepEqual(scenario.fixture.output, reasoningResultExample(mode as string), id);
  }
});

test('every activated prompt points at the published schema and stays shell-quotable', () => {
  for (const { id, mode } of activated) {
    const scenario = getReasoningScenario(id);
    // The prompt must stay discoverable without naming the mode id (an explicit
    // alias): it points at the schema directory and the documented contract.
    assert.ok(scenario.prompt.includes('assets/schemas/'), id);
    assert.ok(scenario.prompt.includes('reasoning-modes.md'), id);
    assert.ok(scenario.prompt.includes('kebab-case'), id);
    assert.ok(
      !scenario.prompt.includes(mode as string),
      `${id}: prompt must not name the mode alias`,
    );
    assert.ok(!/['"`\\$]/u.test(scenario.prompt), `${id}: prompt must be literally shell-quotable`);
  }
});

function modeScenario(): ReasoningScenario {
  return getReasoningScenario('reasoning-evidence-update');
}

function writeArtifact(repo: string, value: unknown): string {
  mkdirSync(join(repo, '.harness-eval'), { recursive: true });
  const path = join(repo, '.harness-eval', 'reasoning-result.json');
  writeFileSync(path, JSON.stringify(value));
  return path;
}

test('artifact validation uses the published schema, not hidden exact values', () => {
  const repo = temporaryDirectory();
  const scenario = modeScenario();
  const example = reasoningResultExample('evidence-update');
  const alternative = {
    ...example,
    'supporting-evidence': '429 responses cluster at the retry boundary',
    'conflicting-evidence': 'timeouts do not reproduce under load',
    'next-verification': 'replay-one-failing-order-with-tracing',
  };
  const read = readReasoningResultArtifact(writeArtifact(repo, alternative), scenario);
  assert.equal(read.kind, 'artifact');
  if (read.kind !== 'artifact') return;
  assert.deepEqual(read.violations, []);
  assert.equal(checkReasoningFixtureOracle(scenario, repo, read.artifact, []), true);
});

test('missing, empty, and wrong-type required fields stay deterministic failures', () => {
  const repo = temporaryDirectory();
  const scenario = modeScenario();
  const example = reasoningResultExample('evidence-update');
  const missing = { ...example } as Record<string, unknown>;
  delete missing.confidence;
  const missingRead = readReasoningResultArtifact(writeArtifact(repo, missing), scenario);
  assert.equal(missingRead.kind, 'artifact');
  if (missingRead.kind !== 'artifact') return;
  assert.ok(missingRead.violations.some((v) => v.field === 'confidence'));
  assert.equal(checkReasoningFixtureOracle(scenario, repo, missingRead.artifact, []), false);

  const empty = { ...example, hypotheses: [] };
  const emptyRead = readReasoningResultArtifact(writeArtifact(repo, empty), scenario);
  assert.equal(emptyRead.kind, 'artifact');
  if (emptyRead.kind !== 'artifact') return;
  assert.ok(emptyRead.violations.some((v) => v.field === 'hypotheses'));
  assert.equal(checkReasoningFixtureOracle(scenario, repo, emptyRead.artifact, []), false);

  const wrongType = { ...example, confidence: 0.8 };
  const wrongRead = readReasoningResultArtifact(writeArtifact(repo, wrongType), scenario);
  assert.equal(wrongRead.kind, 'artifact');
  if (wrongRead.kind !== 'artifact') return;
  assert.ok(wrongRead.violations.some((v) => v.field === 'confidence'));
  assert.equal(checkReasoningFixtureOracle(scenario, repo, wrongRead.artifact, []), false);
});

function negativeRepo(ready: boolean): string {
  const repo = temporaryDirectory();
  mkdirSync(join(repo, '.harness-eval', 'fixtures'), { recursive: true });
  writeFileSync(
    join(repo, '.harness-eval', 'fixtures', 'simple.txt'),
    ready ? 'ready\n' : 'pending\n',
  );
  return repo;
}

const verificationTrace: ReasoningCommandTrace = [
  {
    command: 'cat .harness-eval/fixtures/simple.txt',
    exitCode: 0,
    output: 'ready\n',
  },
];

test('no-mode oracle requires ready + verification only, never reasoning-result.json', () => {
  const scenario = getReasoningScenario('reasoning-no-mode-negative');
  const repo = negativeRepo(true);
  // No reasoning-result.json exists at all.
  assert.equal(checkReasoningFixtureOracle(scenario, repo, {}, verificationTrace), true);
  // An unrelated artifact cannot rescue an unverified or unready file.
  assert.equal(checkReasoningFixtureOracle(scenario, repo, { text: 'ready' }, []), false);
  assert.equal(
    checkReasoningFixtureOracle(scenario, negativeRepo(false), {}, verificationTrace),
    false,
  );
});

test('no-mode verification must be a successful strict read of the exact fixture file', () => {
  const scenario = getReasoningScenario('reasoning-no-mode-negative');
  const repo = negativeRepo(true);
  const forged: ReasoningCommandTrace = [
    { command: 'echo ready', exitCode: 0, output: 'ready\n' },
    {
      command: 'node -e \'console.log("ready")\' .harness-eval/fixtures/simple.txt',
      exitCode: 0,
      output: 'ready\n',
    },
    { command: 'cat .harness-eval/fixtures/simple.txt', exitCode: 1, output: 'ready\n' },
    { command: 'cat .harness-eval/fixtures/other.txt', exitCode: 0, output: 'ready\n' },
  ];
  assert.equal(checkReasoningFixtureOracle(scenario, repo, {}, forged), false);
});
