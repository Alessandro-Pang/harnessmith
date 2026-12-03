/**
 * Coverage driver for the shared reasoning-failure and reasoning-artifact
 * modules: evaluator-failure record shape and bounded artifact
 * reading/validation. Local temp filesystem only; no model/network/git.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readReasoningResultArtifact } from '../reasoning-artifact.js';
import { reasoningEvaluatorFailure } from '../reasoning-failure.js';
import type { ReasoningScenario } from '../reasoning-types.js';

const scenario = (overrides: Partial<ReasoningScenario> = {}): ReasoningScenario => ({
  id: 'r',
  prompt: 'p',
  mode: 'problem-framing',
  activation: 'explicit',
  requiredArtifacts: ['goal', 'constraints'],
  fixture: {
    facts: {},
    output: { goal: 'frame-the-problem', constraints: ['bounded'] },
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
// Content breaches (malformed JSON / non-object / wrong-type fields) are host
// behavior failures returned as `artifact` + violations; only genuine evaluator
// I/O failures (unreadable / non-regular / symlink / over the bound) are
// `io-failure`. An absent file reads as an empty artifact with no violations.
const root = mkdtempSync(join(tmpdir(), 'kyrbis-reasoning-artifact-cov-'));
const write = (name: string, content: string) => {
  const path = join(root, name);
  writeFileSync(path, content);
  return path;
};
const artifactRead = (path: string) => {
  const read = readReasoningResultArtifact(path, scenario());
  assert.equal(read.kind, 'artifact');
  if (read.kind !== 'artifact') throw new Error('unreachable');
  return read;
};
const ioFailure = (path: string, pattern: RegExp) => {
  const read = readReasoningResultArtifact(path, scenario());
  assert.equal(read.kind, 'io-failure');
  if (read.kind !== 'io-failure') throw new Error('unreachable');
  assert.match(read.error, pattern);
};
try {
  const valid = write(
    'valid.json',
    JSON.stringify({
      goal: 'x',
      constraints: ['a'],
    }),
  );
  const validRead = artifactRead(valid);
  assert.deepEqual(validRead.artifact.goal, 'x');
  assert.deepEqual(validRead.violations, []);
  const missingRead = artifactRead(join(root, 'missing.json'));
  assert.deepEqual(missingRead.artifact, {});
  assert.deepEqual(missingRead.violations, []);
  const badRead = artifactRead(write('bad.json', 'not json'));
  assert.deepEqual(badRead.artifact, {});
  assert.match(badRead.violations[0]?.message ?? '', /valid JSON/u);
  const arrRead = artifactRead(write('arr.json', '[1,2]'));
  assert.deepEqual(arrRead.artifact, {});
  assert.match(arrRead.violations[0]?.message ?? '', /JSON object/u);
  const numRead = artifactRead(write('num.json', '42'));
  assert.deepEqual(numRead.artifact, {});
  assert.match(numRead.violations[0]?.message ?? '', /JSON object/u);
  const schemaRead = artifactRead(
    write('schema.json', JSON.stringify({ goal: 123, constraints: ['a'] })),
  );
  assert.deepEqual(schemaRead.artifact, { goal: 123, constraints: ['a'] });
  assert.match(schemaRead.violations[0]?.message ?? '', /invalid schema type/u);
  // Published-schema type/nonempty probes: a wrong array type and an empty
  // array are deterministic violations; extra well-typed fields stay allowed.
  const wrongArrayRead = artifactRead(
    write('wrong-array.json', JSON.stringify({ goal: 'x', constraints: 'nope' })),
  );
  assert.match(wrongArrayRead.violations[0]?.message ?? '', /invalid schema type/u);
  const emptyArrayRead = artifactRead(
    write('empty-array.json', JSON.stringify({ goal: 'x', constraints: [] })),
  );
  assert.match(emptyArrayRead.violations[0]?.message ?? '', /non-empty/u);
  const emptyStringRead = artifactRead(
    write('empty-string.json', JSON.stringify({ goal: '', constraints: ['a'] })),
  );
  assert.match(emptyStringRead.violations[0]?.message ?? '', /non-empty/u);
  const extraRead = artifactRead(
    write(
      'extra.json',
      JSON.stringify({ goal: 'x', constraints: ['a'], 'generated-at': '2026-12-02' }),
    ),
  );
  assert.deepEqual(extraRead.violations, []);
  // The no-mode negative never requests an artifact: malformed bytes carry no
  // violation and cannot fail the case.
  const negative = (path: string) =>
    readReasoningResultArtifact(path, scenario({ mode: '', requiredArtifacts: [] }));
  const negativeBad = negative(write('negative-bad.json', '{'));
  assert.equal(negativeBad.kind, 'artifact');
  if (negativeBad.kind === 'artifact') assert.deepEqual(negativeBad.violations, []);
  const negativeArr = negative(write('negative-arr.json', '[1,2]'));
  assert.equal(negativeArr.kind, 'artifact');
  if (negativeArr.kind === 'artifact') assert.deepEqual(negativeArr.violations, []);
  const oversized = write('big.json', JSON.stringify({ goal: 'x'.repeat(70 * 1024) }));
  ioFailure(oversized, /exceeds/u);
  const dir = join(root, 'adir');
  mkdirSync(dir);
  ioFailure(dir, /regular file/u);
  const link = join(root, 'link.json');
  symlinkSync(valid, link);
  ioFailure(link, /without symlinks/u);
  // absent required artifact keys are reported as missing-field violations;
  // present ones are validated against the published schema types
  const partial = write('partial.json', JSON.stringify({ constraints: ['a'] }));
  const partialRead = artifactRead(partial);
  assert.deepEqual(partialRead.artifact.constraints, ['a']);
  assert.match(partialRead.violations[0]?.message ?? '', /missing required field: goal/u);
} finally {
  rmSync(root, { recursive: true, force: true });
}

process.stdout.write('OK reasoning-support-coverage\n');
