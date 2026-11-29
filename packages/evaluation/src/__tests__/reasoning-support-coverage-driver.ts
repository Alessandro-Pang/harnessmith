/**
 * Coverage driver for the shared reasoning-failure and reasoning-artifact
 * modules: evaluator-failure record shape and bounded artifact
 * reading/validation. Local temp filesystem only; no model/network/git.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readReasoningResultArtifact } from '../reasoning/reasoning-artifact.js';
import { reasoningEvaluatorFailure } from '../reasoning/reasoning-failure.js';
import type { ReasoningScenario } from '../reasoning/reasoning-types.js';

const scenario = (overrides: Partial<ReasoningScenario> = {}): ReasoningScenario => ({
  id: 'r',
  prompt: 'p',
  mode: 'problem-framing',
  activation: 'explicit',
  requiredArtifacts: ['goal', 'constraints'],
  fixture: {
    facts: {},
    output: { nextVerification: 'measure', confirmationNeeded: false, items: [] },
  },
  ...overrides,
});

// --- reasoningEvaluatorFailure ---------------------------------------------
const withMode = reasoningEvaluatorFailure(scenario(), 'boom');
assert.equal(withMode.outcome, 'evaluator-failed');
assert.equal(withMode.id, 'r');
assert.equal(withMode.error, 'boom');
assert.equal(withMode.evidence.semanticReview, 'pending');
assert.deepEqual(withMode.evidence.missingArtifacts, ['goal', 'constraints']);
assert.equal(withMode.evidence.hostCompleted, false);
const noMode = reasoningEvaluatorFailure(scenario({ mode: '' }), 'boom');
assert.equal(noMode.evidence.semanticReview, 'not-applicable');

// --- readReasoningResultArtifact -------------------------------------------
const root = mkdtempSync(join(tmpdir(), 'kyrbis-reasoning-artifact-cov-'));
const write = (name: string, content: string) => {
  const path = join(root, name);
  writeFileSync(path, content);
  return path;
};
try {
  const valid = write(
    'valid.json',
    JSON.stringify({
      goal: 'x',
      constraints: ['a'],
      nextVerification: 'measure',
      confirmationNeeded: false,
      items: [],
    }),
  );
  assert.deepEqual(readReasoningResultArtifact(valid, scenario()).goal, 'x');
  assert.deepEqual(readReasoningResultArtifact(join(root, 'missing.json'), scenario()), {});
  assert.throws(
    () => readReasoningResultArtifact(write('bad.json', 'not json'), scenario()),
    /valid JSON/u,
  );
  assert.throws(
    () => readReasoningResultArtifact(write('arr.json', '[1,2]'), scenario()),
    /JSON object/u,
  );
  assert.throws(
    () => readReasoningResultArtifact(write('num.json', '42'), scenario()),
    /JSON object/u,
  );
  assert.throws(
    () =>
      readReasoningResultArtifact(write('schema.json', JSON.stringify({ goal: 123 })), scenario()),
    /invalid schema type/u,
  );
  assert.throws(
    () =>
      readReasoningResultArtifact(
        write('fixture.json', JSON.stringify({ nextVerification: 123 })),
        scenario(),
      ),
    /fixture field has an invalid schema type/u,
  );
  assert.throws(
    () =>
      readReasoningResultArtifact(
        write('fixture2.json', JSON.stringify({ items: 'nope' })),
        scenario(),
      ),
    /fixture field/u,
  );
  assert.throws(
    () =>
      readReasoningResultArtifact(
        write('fixture3.json', JSON.stringify({ confirmationNeeded: 'yes' })),
        scenario(),
      ),
    /fixture field/u,
  );
  const oversized = write('big.json', JSON.stringify({ goal: 'x'.repeat(70 * 1024) }));
  assert.throws(() => readReasoningResultArtifact(oversized, scenario()), /exceeds/u);
  const dir = join(root, 'adir');
  mkdirSync(dir);
  assert.throws(() => readReasoningResultArtifact(dir, scenario()), /regular file/u);
  const link = join(root, 'link.json');
  symlinkSync(valid, link);
  assert.throws(() => readReasoningResultArtifact(link, scenario()), /without symlinks/u);
  // absent required artifact keys are skipped; present ones validated
  const partial = write('partial.json', JSON.stringify({ constraints: ['a'] }));
  assert.deepEqual(readReasoningResultArtifact(partial, scenario()).constraints, ['a']);
} finally {
  rmSync(root, { recursive: true, force: true });
}

process.stdout.write('OK reasoning-support-coverage\n');
