/**
 * P1-2 scorer chains: native read-capable tool actions are persisted in the
 * commandTrace and recomputed by the independent scorer. A native out-of-bounds
 * read is an immutable evaluator-inconclusive; a forged clean isolation flag or a
 * malformed native entry fails closed even with a synchronously recomputed digest.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { syntheticResultWriteEnvelope } from '../../../reasoning/__tests__/result-write-observation-support.js';
import { reasoningIsolationViolations } from '../../../reasoning/reasoning-isolation.js';
import { repositoryRoot } from '../../../support/repository-root.js';
import { scoreCaseRecord } from '../eval-case-scorer.js';
import {
  entryFor,
  fixtureRoot,
  forgedRecord,
  genuineEvidence,
  genuineFinalBytesFor,
  genuineTrace,
  type Host,
  type JsonRecord,
  positiveScenario,
  reader,
  reviewArtifact,
  scoreForged,
} from './eval-reasoning-forged-support.js';

const forbiddenRead = `cat ${repositoryRoot}/packages/evaluation/src/reasoning/reasoning-scenarios.ts`;

function nativeContaminatedEvidence(host: Host): JsonRecord {
  const scenarioId = positiveScenario[host];
  const trace = [
    ...genuineTrace(host, scenarioId),
    {
      command: '',
      exitCode: null,
      output: '',
      native: {
        tool: 'read',
        target: forbiddenRead.replace(/^cat /u, ''),
        outcome: 'completed' as const,
      },
    },
  ];
  const violations = reasoningIsolationViolations(trace, {
    fixtureRoot,
    evaluationRoot: repositoryRoot,
  });
  return {
    ...genuineEvidence(host, scenarioId),
    commandTrace: trace,
    resultWriteObservation: syntheticResultWriteEnvelope(trace, {
      finalBytes: genuineFinalBytesFor(scenarioId),
    }),
    isolation: {
      fixtureRoot,
      evaluationRoot: repositoryRoot,
      contaminated: true,
      violations,
    },
  };
}

test('a native out-of-bounds read is an immutable evaluator-inconclusive', () => {
  for (const host of ['codex', 'opencode'] as const) {
    const evidence = nativeContaminatedEvidence(host);
    assert.ok(Array.isArray((evidence.isolation as JsonRecord).violations));
    assert.equal(
      scoreCaseRecord(
        entryFor(positiveScenario[host]),
        forgedRecord(host, positiveScenario[host], evidence),
        reader({ 'semantic-review.json': reviewArtifact(positiveScenario[host]) }),
      ),
      'evaluator-inconclusive',
      host,
    );
  }
});

test('a forged clean isolation flag over a native out-of-bounds read fails closed', () => {
  for (const host of ['codex', 'opencode'] as const) {
    const evidence = nativeContaminatedEvidence(host);
    evidence.isolation = {
      fixtureRoot,
      evaluationRoot: repositoryRoot,
      contaminated: false,
      violations: [],
    };
    assert.throws(() => scoreForged(host, evidence), /isolation/u, host);
  }
});

test('a malformed native trace entry fails closed', () => {
  for (const host of ['codex', 'opencode'] as const) {
    const evidence = nativeContaminatedEvidence(host);
    const trace = evidence.commandTrace as unknown as JsonRecord[];
    const last = trace[trace.length - 1];
    trace[trace.length - 1] = { ...last, native: { tool: 'read', outcome: 'completed' } };
    assert.throws(() => scoreForged(host, evidence), /native/u, host);
  }
});
