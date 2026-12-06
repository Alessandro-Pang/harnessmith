import assert from 'node:assert/strict';
import { test } from 'vitest';
import { readMemoryScenario } from '../../catalog/memory-catalog.js';
import { digest } from '../../state/memory-state.js';
import { createMemoryEvaluationRecord } from '../memory-record.js';

const catalog = {
  scenarios: [
    {
      id: 'one-shot-request',
      scope: 'project-memory',
      expectedDecision: 'no-write',
      expectedAction: 'no-change',
      promptVariants: ['p0'],
      setup: { globalMemory: 'empty', projectMemory: 'empty', taskCount: 1 },
      stateContract: { kind: 'no-write', deterministic: true },
    },
  ],
};

function passingInput() {
  const scenario = readMemoryScenario(catalog, 'one-shot-request');
  return {
    host: { adapter: 'codex', product: 'Codex CLI', version: '1', model: 'm', modelVersion: '1' },
    caseSha256: 'a'.repeat(64),
    scenario,
    variant: 0,
    runId: 'run-1',
    packageVersion: '0.0.0',
    packageArtifactSha256: 'b'.repeat(64),
    startedAt: '2026-12-05T00:00:00.000Z',
    action: 'no-change' as const,
    typed: undefined,
    verification: {
      transition: 'no-change' as const,
      outcome: 'passed' as const,
      failureCategory: null,
      actualDecision: 'no-write' as const,
      reasons: [],
      stateChanged: false,
    },
    initial: { files: {} },
    final: { files: {} },
    changedPaths: [],
    verifier: { command: 'memory check', exitCode: 0, passed: true, sha256: 'c'.repeat(64) },
    hostEvaluatorFailed: false,
    criticalForbidden: false,
    contract: scenario.stateContract,
    contractResult: { outcome: 'passed' as const, reasons: [] },
    semanticInitialDigest: digest('{}'),
    semanticFinalDigest: digest('{}'),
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
}

test('an evaluator-repository access makes a passing memory case evaluator-inconclusive', () => {
  const path = '/work/evaluator/packages/evaluation/catalog/memory/scenarios.v1.json';
  const record = createMemoryEvaluationRecord({
    ...passingInput(),
    evaluationSourceAccesses: [{ turn: 1, path }],
  });

  assert.equal(record.outcome, 'evaluator-inconclusive');
  assert.equal(record.failureCategory, 'evaluator-inconclusive');
  assert.match(record.notes, /accessed the evaluator repository \(1\)/u);
  assert.ok(record.notes.includes(path));
});

test('the access note stays inside the record schema bound however many paths there are', () => {
  const accesses = Array.from({ length: 50 }, (_, index) => ({
    turn: 1,
    path: `/work/evaluator/${'x'.repeat(900)}/${index}.json`,
  }));
  const record = createMemoryEvaluationRecord({
    ...passingInput(),
    evaluationSourceAccesses: accesses,
  });

  assert.ok(record.notes.length <= 4096, `notes length ${record.notes.length}`);
  assert.match(record.notes, /\(50\)/u);
});

test('an evaluator failure still outranks the access and no access leaves the verdict alone', () => {
  const failed = createMemoryEvaluationRecord({
    ...passingInput(),
    hostEvaluatorFailed: true,
    evaluationSourceAccesses: [{ turn: 1, path: '/work/evaluator/package.json' }],
  });
  assert.equal(failed.outcome, 'evaluator-failed');

  const clean = createMemoryEvaluationRecord({ ...passingInput(), evaluationSourceAccesses: [] });
  assert.equal(clean.outcome, 'passed');
  assert.doesNotMatch(clean.notes, /evaluator repository/u);
});
