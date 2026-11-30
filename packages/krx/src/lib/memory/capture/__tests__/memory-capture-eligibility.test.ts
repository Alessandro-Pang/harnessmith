import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, elementAt, harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { runCli } from '../../../../cli.js';
import {
  type CaptureEligibilityInput,
  evaluateCaptureEligibility,
} from '../../input/memory-capture-eligibility.js';

function eligibleInput(overrides: Partial<CaptureEligibilityInput> = {}): CaptureEligibilityInput {
  return {
    evaluation: 'complete',
    candidateKind: 'finding',
    retention: 'durable',
    taskReadOnly: true,
    highValue: true,
    rootInitialized: true,
    typedWriter: 'capture-finding',
    authorized: true,
    source: 'verified',
    containsSecret: false,
    sensitiveData: 'none',
    cheaplyRecoverable: false,
    oneShotAuthorization: false,
    authoritativeDuplicate: false,
    existingMatch: 'none',
    ...overrides,
  };
}

test('negative eligibility rejects unsafe or non-durable candidates before value routing', () => {
  assert.deepEqual(evaluateCaptureEligibility(eligibleInput({ containsSecret: true })), {
    version: 1,
    status: 'blocked',
    eligible: false,
    reasonCode: 'secret-detected',
  });
  assert.equal(
    evaluateCaptureEligibility(eligibleInput({ sensitiveData: 'unredacted' })).reasonCode,
    'unredacted-sensitive-data',
  );
  assert.equal(
    evaluateCaptureEligibility(eligibleInput({ oneShotAuthorization: true })).reasonCode,
    'one-shot-authorization',
  );
  assert.equal(
    evaluateCaptureEligibility(eligibleInput({ cheaplyRecoverable: true })).reasonCode,
    'cheaply-recoverable-current-state',
  );
  assert.equal(
    evaluateCaptureEligibility(eligibleInput({ authoritativeDuplicate: true })).reasonCode,
    'authoritative-fact-duplicate',
  );
});

test('task read-only status does not decide managed sidecar eligibility', () => {
  const readOnly = evaluateCaptureEligibility(eligibleInput({ taskReadOnly: true }));
  const mutable = evaluateCaptureEligibility(eligibleInput({ taskReadOnly: false }));
  assert.deepEqual(readOnly, mutable);
  assert.equal(readOnly.status, 'proposed');
  assert.equal(readOnly.eligible, true);
  assert.equal(readOnly.reasonCode, 'typed-create-ready');
});

test('evaluation distinguishes missing execution, blockers, proposals, and duplicate reconciliation', () => {
  assert.equal(
    evaluateCaptureEligibility(eligibleInput({ evaluation: 'not-run' })).status,
    'not-evaluated',
  );
  assert.equal(
    evaluateCaptureEligibility(eligibleInput({ source: 'missing' })).reasonCode,
    'source-missing',
  );
  assert.equal(
    evaluateCaptureEligibility(eligibleInput({ source: 'inferred' })).reasonCode,
    'source-inferred-only',
  );
  assert.equal(
    evaluateCaptureEligibility(eligibleInput({ authorized: false })).reasonCode,
    'authorization-missing',
  );
  assert.equal(
    evaluateCaptureEligibility(eligibleInput({ rootInitialized: false })).reasonCode,
    'memory-root-uninitialized',
  );
  assert.equal(
    evaluateCaptureEligibility(eligibleInput({ typedWriter: 'none' })).reasonCode,
    'typed-writer-unavailable',
  );
  assert.equal(
    evaluateCaptureEligibility(eligibleInput({ typedWriter: 'capture-input' })).reasonCode,
    'typed-writer-mismatch',
  );
  assert.equal(
    evaluateCaptureEligibility(eligibleInput({ existingMatch: 'same' })).reasonCode,
    'semantic-duplicate',
  );
  assert.equal(
    evaluateCaptureEligibility(eligibleInput({ existingMatch: 'source-update' })).reasonCode,
    'typed-source-update-ready',
  );
});

test('memory evaluate-capture emits stable machine-readable status and reason code', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-capture-eligibility-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const payload = join(root, 'capture.json');
  writeFileSync(payload, JSON.stringify(eligibleInput({ rootInitialized: false })));
  const io = capturedIo();

  assert.equal(
    runCli(['memory', 'evaluate-capture', '--payload-file', payload, '--json'], {
      runtime: harnessRuntime(root),
      io,
    }),
    0,
    io.errors.join('\n'),
  );
  assert.deepEqual(JSON.parse(elementAt(io.logs, 0)), {
    version: 1,
    status: 'proposed',
    eligible: false,
    reasonCode: 'memory-root-uninitialized',
  });
});

test('memory evaluate-capture is self-describing without reading the source', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-capture-eligibility-help-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);

  // `--help` names every key, every enum value, and a paste-ready example.
  const help = capturedIo();
  runCli(['memory', 'evaluate-capture', '--help'], { runtime, io: help });
  const helpText = help.logs.join('\n');
  for (const key of Object.keys(eligibleInput()))
    assert.match(helpText, new RegExp(`\\b${key}\\b`));
  assert.match(helpText, /"capture-experience"/);
  assert.match(helpText, /not the output of discover-candidates/);
  const example = helpText.slice(helpText.indexOf('{'), helpText.lastIndexOf('}') + 1);
  assert.deepEqual(
    Object.keys(JSON.parse(example.replace(/\n\s*/g, ''))).sort(),
    Object.keys(eligibleInput()).sort(),
  );

  // Closed value sets are enforced at the payload layer, naming the allowed values.
  const badEnum = join(root, 'bad-enum.json');
  writeFileSync(badEnum, JSON.stringify(eligibleInput({ candidateKind: 'bogus' as 'finding' })));
  assert.throws(
    () =>
      runCli(['memory', 'evaluate-capture', '--payload-file', badEnum, '--json'], {
        runtime,
        io: capturedIo(),
      }),
    /candidateKind must be one of input, experience, finding, handoff, profile/,
  );

  // Feeding a discover-candidates shaped payload fails once, with the full allowed key list.
  const payload = join(root, 'candidate-shaped.json');
  writeFileSync(payload, JSON.stringify({ kind: 'finding', retention: 'durable' }));
  assert.throws(
    () =>
      runCli(['memory', 'evaluate-capture', '--payload-file', payload, '--json'], {
        runtime,
        io: capturedIo(),
      }),
    /unknown key: kind; allowed keys: evaluation, candidateKind, .*existingMatch/,
  );
});
