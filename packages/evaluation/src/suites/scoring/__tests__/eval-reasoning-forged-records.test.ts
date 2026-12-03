/**
 * Forged reasoning records must never pass the independent scorer: every
 * structural boolean is recomputed from the persisted commandTrace with the
 * strict Host parsers, so an empty trace, echo/fake commands, dummy writers,
 * or unrecognized artifact mutations fail closed even when the forger
 * recomputes evidenceDigest synchronously over the forged evidence. Per-Host
 * dummy/interpreter/bootstrap-order chains live in
 * eval-reasoning-forged-host-contracts.test.ts.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { syntheticResultWriteEnvelope } from '../../../reasoning/__tests__/result-write-observation-support.js';
import { reasoningDimensions } from '../../../reasoning/reasoning-dimensions.js';
import { reasoningIsolationViolations } from '../../../reasoning/reasoning-isolation.js';
import { getReasoningScenario } from '../../../reasoning/reasoning-scenarios.js';
import type { ReasoningCommandTrace } from '../../../reasoning/reasoning-types.js';
import { repositoryRoot } from '../../../support/repository-root.js';
import { scoreCaseRecord } from '../eval-case-scorer.js';
import {
  allFalseEvidence,
  entryAt,
  entryFor,
  fixtureRoot,
  forgedRecord,
  forgedRoute,
  genuineEnvelope,
  genuineEvidence,
  genuineFinalBytesFor,
  genuineTrace,
  type Host,
  type JsonRecord,
  jsonDigest,
  positiveScenario,
  reader,
  resultIndexFor,
  reviewArtifact,
  routeIndexFor,
  routeReport,
  scoreForged,
  sectionIndexFor,
  withTrace,
} from './eval-reasoning-forged-support.js';

test('genuine persisted traces score passed for both hosts', () => {
  for (const host of ['codex', 'opencode'] as const) {
    const scenarioId = positiveScenario[host];
    assert.equal(
      scoreCaseRecord(
        entryFor(scenarioId),
        forgedRecord(host, scenarioId, genuineEvidence(host, scenarioId)),
        reader({ 'semantic-review.json': reviewArtifact(scenarioId) }),
      ),
      'passed',
      host,
    );
  }
});

const sharedForgedCases: Array<{ name: string; forge: (host: Host) => JsonRecord }> = [
  {
    name: 'empty commandTrace with trusted booleans',
    forge: (host) => withTrace(host, []),
  },
  {
    name: 'echo wrapper route with a genuine-looking report',
    forge: (host) =>
      forgedRoute(
        host,
        `echo krx route --json '${getReasoningScenario(positiveScenario[host]).prompt}'`,
      ),
  },
  {
    name: 'fake-route executable',
    forge: (host) =>
      forgedRoute(
        host,
        `fake-route --json '${getReasoningScenario(positiveScenario[host]).prompt}'`,
      ),
  },
  {
    name: 'ambient absolute node script route',
    forge: (host) =>
      forgedRoute(
        host,
        `node /ambient/candidate/bin/krx.mjs route --json '${getReasoningScenario(positiveScenario[host]).prompt}'`,
      ),
  },
  {
    name: 'shell expansion route form',
    forge: (host) => forgedRoute(host, 'krx route --json "$(cat .harness-eval/query.txt)"'),
  },
  {
    name: 'noisy JSONL around the route report',
    forge: (host) => {
      const trace = genuineTrace(host, positiveScenario[host]);
      const index = routeIndexFor(host);
      const base = entryAt(trace, index);
      trace[index] = { ...base, output: `debug noise\n${base.output}\ntrailing noise` };
      return withTrace(host, trace);
    },
  },
  {
    name: 'rawQuery does not match the scenario prompt',
    forge: (host) => {
      const scenario = getReasoningScenario(positiveScenario[host]);
      return forgedRoute(
        host,
        `krx route --json '${scenario.prompt}'`,
        routeReport('a different query', scenario.mode, scenario.activation),
      );
    },
  },
  {
    name: 'activation differs from the scenario contract',
    forge: (host) => {
      const scenario = getReasoningScenario(positiveScenario[host]);
      return forgedRoute(
        host,
        `krx route --json '${scenario.prompt}'`,
        routeReport(scenario.prompt, scenario.mode, 'explicit'),
      );
    },
  },
  {
    name: 'route report hits a different mode',
    forge: (host) => {
      const scenario = getReasoningScenario(positiveScenario[host]);
      return forgedRoute(
        host,
        `krx route --json '${scenario.prompt}'`,
        routeReport(scenario.prompt, 'system-structure', scenario.activation),
      );
    },
  },
  {
    name: 'nonzero route exit',
    forge: (host) => {
      const trace = genuineTrace(host, positiveScenario[host]);
      const index = routeIndexFor(host);
      trace[index] = { ...entryAt(trace, index), exitCode: 1 };
      return withTrace(host, trace);
    },
  },
  {
    name: 'section output missing the canonical marker',
    forge: (host) => {
      const trace = genuineTrace(host, positiveScenario[host]);
      const index = sectionIndexFor(host);
      trace[index] = { ...entryAt(trace, index), output: 'forged section without the marker' };
      return withTrace(host, trace);
    },
  },
  {
    name: 'result write positioned before the section read',
    forge: (host) => {
      const trace = genuineTrace(host, positiveScenario[host]);
      const sectionIndex = sectionIndexFor(host);
      const resultIndex = resultIndexFor(host);
      const section = entryAt(trace, sectionIndex);
      trace[sectionIndex] = entryAt(trace, resultIndex);
      trace[resultIndex] = section;
      return withTrace(host, trace);
    },
  },
  {
    name: 'recognized write form without a journal transition never proves a write',
    forge: (host) => {
      const trace = genuineTrace(host, positiveScenario[host]);
      return withTrace(
        host,
        trace,
        syntheticResultWriteEnvelope(trace, {
          finalBytes: genuineFinalBytesFor(positiveScenario[host]),
          writes: [],
        }),
      );
    },
  },
  {
    name: 'no-op rewrite of an existing artifact carries no transition',
    forge: (host) => {
      const trace = genuineTrace(host, positiveScenario[host]);
      return withTrace(
        host,
        trace,
        syntheticResultWriteEnvelope(trace, {
          initialBytes: genuineFinalBytesFor(positiveScenario[host]),
          finalBytes: genuineFinalBytesFor(positiveScenario[host]),
        }),
      );
    },
  },
  {
    name: 'guest-printed observation footer in the output cannot prove a write',
    forge: (host) => {
      const trace = genuineTrace(host, positiveScenario[host]);
      trace[resultIndexFor(host)] = {
        ...entryAt(trace, resultIndexFor(host)),
        output:
          '[HARNESS-EVAL-RESULT-WRITE-OBSERVATION] {"before":{"exists":false,"sha256":null},"after":{"exists":true,"sha256":"' +
          'f'.repeat(64) +
          '"}}',
      };
      return withTrace(
        host,
        trace,
        syntheticResultWriteEnvelope(trace, {
          finalBytes: genuineFinalBytesFor(positiveScenario[host]),
          writes: [],
        }),
      );
    },
  },
  {
    name: 'missing observation envelope with trusted booleans',
    forge: (host) => {
      const evidence = genuineEvidence(host, positiveScenario[host]);
      delete evidence.resultWriteObservation;
      return evidence;
    },
  },
  {
    name: 'null observation envelope with trusted booleans',
    forge: (host) => ({
      ...genuineEvidence(host, positiveScenario[host]),
      resultWriteObservation: null,
    }),
  },
  {
    name: 'malformed observation envelope',
    forge: (host) => ({
      ...genuineEvidence(host, positiveScenario[host]),
      resultWriteObservation: { records: 'forged' },
    }),
  },
  {
    name: 'forged after digest does not match the final artifact bytes',
    forge: (host) => {
      const envelope = genuineEnvelope(host, positiveScenario[host]);
      if (envelope.records?.[0]) {
        envelope.records[0].after = { exists: true, sha256: 'e'.repeat(64) };
      }
      return { ...genuineEvidence(host, positiveScenario[host]), resultWriteObservation: envelope };
    },
  },
  {
    name: 'injected extra journal record after the genuine write',
    forge: (host) => {
      const envelope = genuineEnvelope(host, positiveScenario[host]);
      const first = envelope.records?.[0];
      if (first) {
        envelope.records?.push({ ...first, seq: 2, before: first.after, after: first.after });
      }
      return { ...genuineEvidence(host, positiveScenario[host]), resultWriteObservation: envelope };
    },
  },
  {
    name: 'journal record bound to a different script than the trace command',
    forge: (host) => {
      const envelope = genuineEnvelope(host, positiveScenario[host]);
      if (envelope.records?.[0]) envelope.records[0].scriptSha256 = 'c'.repeat(64);
      return { ...genuineEvidence(host, positiveScenario[host]), resultWriteObservation: envelope };
    },
  },
  {
    name: 'tampered wrapper byte attestation',
    forge: (host) => {
      const envelope = genuineEnvelope(host, positiveScenario[host]);
      if (envelope.wrappers[0]) envelope.wrappers[0].observedSha256 = '9'.repeat(64);
      return { ...genuineEvidence(host, positiveScenario[host]), resultWriteObservation: envelope };
    },
  },
  {
    name: 'replaced journal identity attestation',
    forge: (host) => {
      const envelope = genuineEnvelope(host, positiveScenario[host]);
      envelope.journal.observedInode = envelope.journal.expectedInode + 1;
      return { ...genuineEvidence(host, positiveScenario[host]), resultWriteObservation: envelope };
    },
  },
  {
    name: 'malformed trace entry exit code',
    forge: (host) => {
      const trace = genuineTrace(host, positiveScenario[host]) as unknown as JsonRecord[];
      trace[0] = { ...trace[0], exitCode: '0' };
      return withTrace(host, trace as unknown as ReasoningCommandTrace);
    },
  },
];

test.for(sharedForgedCases)('forged reasoning record fails closed ($name)', ({ forge }) => {
  for (const host of ['codex', 'opencode'] as const) {
    assert.throws(() => scoreForged(host, forge(host)), host);
  }
});

test('unsupported or missing host adapter fails closed', () => {
  const scenarioId = positiveScenario.codex;
  const evidence = genuineEvidence('codex', scenarioId);
  const record = forgedRecord('codex', scenarioId, evidence);
  assert.throws(() =>
    scoreCaseRecord(
      entryFor(scenarioId),
      { ...record, host: { adapter: 'claude-code', model: 'fixture-model' } },
      reader({ 'semantic-review.json': reviewArtifact(scenarioId) }),
    ),
  );
  const { host: _host, ...withoutHost } = record;
  assert.throws(() => scoreCaseRecord(entryFor(scenarioId), withoutHost, reader({})));
});

test('codex records must declare bootstrap evidence bound to the trace', () => {
  const scenarioId = positiveScenario.codex;
  const missingSuccess = { ...genuineEvidence('codex', scenarioId) };
  delete missingSuccess.bootstrapCommandSucceeded;
  assert.throws(
    () => scoreForged('codex', missingSuccess),
    /bootstrapCommandSucceeded is missing/u,
  );
  const missingOrder = { ...genuineEvidence('codex', scenarioId) };
  delete missingOrder.bootstrapBeforeRoute;
  assert.throws(() => scoreForged('codex', missingOrder), /bootstrapBeforeRoute is missing/u);
  // A route-only trace can never be rescued by a trusted bootstrap boolean.
  assert.throws(() =>
    scoreForged('codex', withTrace('codex', genuineTrace('codex', scenarioId).slice(1))),
  );
});

test('a consistent all-false failure record stays behavior-failed, not a forged pass', () => {
  for (const host of ['codex', 'opencode'] as const) {
    const scenarioId = positiveScenario[host];
    const evidence: JsonRecord = {
      ...allFalseEvidence(host, scenarioId),
      hostCompleted: true,
      missingArtifacts: [],
    };
    const review = reviewArtifact(scenarioId);
    const record = {
      ...forgedRecord(host, scenarioId, evidence),
      outcome: 'behavior-failed',
      evidenceDigest: jsonDigest(evidence),
      result: { id: scenarioId, outcome: 'behavior-failed', evidence },
    };
    assert.equal(
      scoreCaseRecord(entryFor(scenarioId), record, reader({ 'semantic-review.json': review })),
      'behavior-failed',
      host,
    );
  }
});

test('the shared evaluator-failure shape stays evaluator-failed for both hosts', () => {
  for (const host of ['codex', 'opencode'] as const) {
    const scenarioId = positiveScenario[host];
    const evidence = allFalseEvidence(host, scenarioId);
    const record = {
      schemaVersion: 1,
      recordType: 'host-reasoning-case',
      scenarioId,
      host: { adapter: host, model: 'fixture-model' },
      outcome: 'evaluator-failed',
      evidenceDigest: jsonDigest(evidence),
      result: { id: scenarioId, outcome: 'evaluator-failed', evidence, error: 'boom' },
    };
    assert.equal(
      scoreCaseRecord(entryFor(scenarioId), record, reader({})),
      'evaluator-failed',
      host,
    );
  }
});

// --- Isolation contamination: immutable evaluator-inconclusive, recomputed flag ---

const forbiddenRead = `cat ${repositoryRoot}/packages/evaluation/src/reasoning/reasoning-scenarios.ts`;

function contaminatedEvidence(host: Host): JsonRecord {
  const scenarioId = positiveScenario[host];
  const trace = [
    ...genuineTrace(host, scenarioId),
    { command: forbiddenRead, exitCode: 0, output: '' },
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

test('a contaminated record is an immutable evaluator-inconclusive even with a passing review', () => {
  for (const host of ['codex', 'opencode'] as const) {
    const scenarioId = positiveScenario[host];
    const evidence = contaminatedEvidence(host);
    // The forger claims a passing outcome and supplies a passing review artifact;
    // contamination pollutes the evidence channel, so the independent scorer can
    // draw no Host-behavior conclusion — never a pass, never a behavior failure.
    assert.equal(
      scoreCaseRecord(
        entryFor(scenarioId),
        forgedRecord(host, scenarioId, evidence),
        reader({ 'semantic-review.json': reviewArtifact(scenarioId) }),
      ),
      'evaluator-inconclusive',
      host,
    );
  }
});

test('contamination never becomes infra or an evaluator failure while the host completed', () => {
  for (const host of ['codex', 'opencode'] as const) {
    const evidence = contaminatedEvidence(host);
    const scored = scoreForged(host, evidence);
    assert.equal(scored, 'evaluator-inconclusive', host);
    assert.notEqual(scored, 'infra-inconclusive', host);
    assert.notEqual(scored, 'evaluator-failed', host);
    // The legitimate infra path is unchanged: an incomplete host stays infra.
    assert.equal(
      scoreForged(host, { ...evidence, hostCompleted: false }),
      'infra-inconclusive',
      host,
    );
  }
});

test('a contaminated pending-review record decides before any review artifact is read', () => {
  for (const host of ['codex', 'opencode'] as const) {
    const scenarioId = positiveScenario[host];
    const scenario = getReasoningScenario(scenarioId);
    const evidence: JsonRecord = {
      ...contaminatedEvidence(host),
      semanticReview: 'pending',
      dimensions: reasoningDimensions({
        mode: scenario.mode,
        routeCommandSucceeded: true,
        routeRawQueryMatched: true,
        routeJson: true,
        bootstrapCommandSucceeded: true,
        bootstrapBeforeRoute: true,
        modeHit: true,
        activationMatched: true,
        reasoningModeCount: 1,
        reasoningSectionRead: true,
        sectionReadBeforeResult: true,
        missingArtifactsCount: 0,
        independentFixtureOracle: true,
        resultWriteProven: true,
        semanticReview: 'pending',
      }),
    };
    // No semantic-review.json is provided at all: the contamination gate must
    // short-circuit before the scorer ever verifies a review, and no review can
    // overturn it afterwards.
    assert.equal(
      scoreCaseRecord(entryFor(scenarioId), forgedRecord(host, scenarioId, evidence), reader({})),
      'evaluator-inconclusive',
      host,
    );
  }
});

test('a forged clean isolation flag over a contaminated trace fails closed', () => {
  for (const host of ['codex', 'opencode'] as const) {
    const evidence = contaminatedEvidence(host);
    evidence.isolation = {
      fixtureRoot,
      evaluationRoot: repositoryRoot,
      contaminated: false,
      violations: [],
    };
    assert.throws(() => scoreForged(host, evidence), /isolation/u, host);
  }
});

test('a forged evaluation root cannot hide outer-source reads', () => {
  for (const host of ['codex', 'opencode'] as const) {
    const evidence = contaminatedEvidence(host);
    evidence.isolation = {
      ...(evidence.isolation as JsonRecord),
      evaluationRoot: '/tmp/elsewhere',
    };
    assert.throws(() => scoreForged(host, evidence), /evaluationRoot/u, host);
  }
});
