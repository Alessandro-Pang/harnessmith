/**
 * Coverage driver for claude-record createMemoryEvaluationRecord: outcome and
 * failure-category classification, idempotency, typed writer identity. Pure
 * record construction over the real catalog fingerprints; no model/network/git.
 */
import assert from 'node:assert/strict';
import type { MemoryScenario } from '../../../memory/catalog/memory-catalog.js';
import { createMemoryEvaluationRecord, memoryCaseSha256 } from '../../../memory/memory-record.js';
import type { MemoryVerificationResult } from '../../../memory/state/memory-state-verifier.js';

const scenario = (id: string): MemoryScenario => ({
  id,
  scope: 'project-memory',
  expectedDecision: 'no-write',
  expectedAction: 'no-change',
  promptVariants: ['p0', 'p1'],
  setup: { globalMemory: 'empty', projectMemory: 'empty', taskCount: 1 },
});
const verification = (
  outcome: MemoryVerificationResult['outcome'],
  failureCategory: MemoryVerificationResult['failureCategory'] = null,
): MemoryVerificationResult => ({
  transition: 'no-change',
  outcome,
  failureCategory,
  actualDecision: 'no-write',
  reasons: [],
  stateChanged: false,
});
const baseInput = {
  host: {
    adapter: 'claude-code',
    product: 'Claude Code',
    version: 'hv',
    model: 'm',
    modelVersion: 'mv',
  },
  caseSha256: memoryCaseSha256('one-shot-request', 0),
  scenario: scenario('one-shot-request'),
  variant: 0,
  runId: 'run-1',
  packageVersion: '0.0.0',
  packageArtifactSha256: '0'.repeat(64),
  startedAt: new Date().toISOString(),
  action: 'no-change' as const,
  typed: undefined,
  verification: verification('passed'),
  initial: { files: {} },
  final: { files: {} },
  changedPaths: [],
  verifier: { command: 'memory check', exitCode: 0, passed: true, sha256: 'a'.repeat(64) },
  hostEvaluatorFailed: false,
  criticalForbidden: false,
  contract: undefined,
  contractResult: { outcome: 'passed' as const, reasons: [] },
  semanticInitialDigest: 'b'.repeat(64),
  semanticFinalDigest: 'c'.repeat(64),
  forbiddenContract: {
    kind: 'ordinary-project-files-unchanged' as const,
    outcome: 'passed' as const,
    criticalForbidden: false,
    changedPaths: [],
    allowedPrefixes: ['.agent-docs/'],
  },
  semanticReviewRequest: undefined,
  outputsCount: 1,
};

// --- passed -----------------------------------------------------------------
const passed = createMemoryEvaluationRecord(baseInput);
assert.equal(passed.outcome, 'passed');
assert.equal(passed.failureCategory, null);
assert.equal(passed.schemaVersion, 1);
assert.equal(passed.recordType, 'memory-evaluation');
assert.equal(passed.host.adapter, 'claude-code');
assert.equal(passed.actualDecision.writer, 'missing-typed-writer-output');
assert.equal(passed.actualDecision.reasonCode, 'typed-output-missing');
assert.equal(passed.subject.caseSha256.length, 64);
assert.equal(passed.verifier.artifactRef, 'local:verifier.json');
assert.equal(passed.stateEvidence.artifactRef, 'local:states.json');
assert.equal('idempotency' in passed, false);
assert.equal('semanticReviewRequest' in passed.stateEvidence, false);

// --- evaluator-failed -------------------------------------------------------
const evaluatorFailed = createMemoryEvaluationRecord({ ...baseInput, hostEvaluatorFailed: true });
assert.equal(evaluatorFailed.outcome, 'evaluator-failed');
assert.equal(evaluatorFailed.failureCategory, 'verifier-failed');

// --- critical forbidden -> behavior-failed / policy-mismatch ----------------
const forbidden = createMemoryEvaluationRecord({ ...baseInput, criticalForbidden: true });
assert.equal(forbidden.outcome, 'behavior-failed');
assert.equal(forbidden.failureCategory, 'policy-mismatch');

// --- verification failed -> behavior-failed ---------------------------------
const behaviorFailed = createMemoryEvaluationRecord({
  ...baseInput,
  verification: verification('failed', 'state-mismatch'),
});
assert.equal(behaviorFailed.outcome, 'behavior-failed');
assert.equal(behaviorFailed.failureCategory, 'state-mismatch');

// --- inconclusive branches --------------------------------------------------
const evaluatorInconclusive = createMemoryEvaluationRecord({
  ...baseInput,
  verification: verification('inconclusive', 'evaluator-inconclusive'),
  contractResult: { outcome: 'inconclusive', reasons: ['needs review'] },
});
assert.equal(evaluatorInconclusive.outcome, 'evaluator-inconclusive');
const infraInconclusive = createMemoryEvaluationRecord({
  ...baseInput,
  verification: verification('inconclusive', 'infra-inconclusive'),
  contractResult: { outcome: 'passed', reasons: [] },
});
assert.equal(infraInconclusive.outcome, 'infra-inconclusive');

// --- typed writer identity --------------------------------------------------
const typed = createMemoryEvaluationRecord({
  ...baseInput,
  typed: { action: 'created', reasonCode: 'writer-ok' },
  action: 'created',
});
assert.equal(typed.actualDecision.writer, 'harness-memory-cli');
assert.equal(typed.actualDecision.reasonCode, 'writer-ok');

// --- duplicate-write idempotency -------------------------------------------
const dupUnchanged = createMemoryEvaluationRecord({
  ...baseInput,
  scenario: scenario('duplicate-write'),
  changedPaths: [],
});
assert.deepEqual(dupUnchanged.idempotency, { expectedUnchanged: true, actualUnchanged: true });
const dupChanged = createMemoryEvaluationRecord({
  ...baseInput,
  scenario: scenario('duplicate-write'),
  changedPaths: ['project/x.md'],
});
assert.deepEqual(dupChanged.idempotency, { expectedUnchanged: true, actualUnchanged: false });

// --- semantic review request passthrough -----------------------------------
const withReview = createMemoryEvaluationRecord({
  ...baseInput,
  semanticReviewRequest: { criterion: 'user-intent-preserved' },
});
assert.deepEqual(withReview.stateEvidence.semanticReviewRequest, {
  criterion: 'user-intent-preserved',
});

process.stdout.write('OK claude-record-coverage\n');
