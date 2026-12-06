import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { getReasoningScenario } from '../../../reasoning/reasoning-scenarios.js';
import { bindCaseEvidence } from '../../../suites/evidence/eval-suite-evidence.js';
import { scoreCaseRecord } from '../../../suites/scoring/eval-case-scorer.js';
import { createOpenCodeAdapter } from '../opencode-adapter.js';
import { recomputeOpenCodeReasoningEvidence } from '../reasoning/reasoning-recompute.js';
import {
  activatedStub,
  assertSecretAbsent,
  BARE_SECRET,
  negativeNativeOdStub,
  negativeStub,
  reasoningAttemptDirectory,
  reasoningEntry,
  stubOpenCode,
  stubPreamble,
} from './opencode-reasoning-stub.js';
import { opencodeAttempt, opencodeContext } from './opencode-test-helpers.js';

test('no-mode negative reasoning passes through the shared flow with independent rebind', async () => {
  const stub = stubOpenCode(negativeStub);
  try {
    const context = opencodeContext();
    const entry = reasoningEntry('reasoning-no-mode-negative');
    const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
    assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
    const rebound = bindCaseEvidence(
      context.outputDir,
      entry,
      { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
      context.expectedPackageSha256,
      context.model,
      'opencode',
    );
    assert.ok(rebound.recordRef && rebound.recordSha256, rebound.evidenceError);
    const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
    assert.equal(record.recordType, 'host-reasoning-case');
    assert.equal(record.host.adapter, 'opencode');
    assert.equal(record.host.reasoningEffort, 'medium');
    assert.equal(record.outcome, 'passed');
    assert.equal(record.result.evidence.independentFixtureOracle, true);
    assert.equal(record.result.evidence.modeHit, false);
    assert.equal(record.result.evidence.semanticReview, 'not-applicable');
    // P1-1: the producer persists the parent-read fixture bytes/digest and the
    // independent scorer recomputes the no-mode oracle from them (known-pass).
    const fixtureOracle = record.result.evidence.fixtureOracle;
    assert.ok(fixtureOracle, 'producer must persist the parent-read fixtureOracle');
    assert.equal(fixtureOracle.bytes, 'ready\n');
    assert.equal(typeof fixtureOracle.sha256, 'string');
    const scored = scoreCaseRecord(entry, record, (artifactPath: string) =>
      readFileSync(join(reasoningAttemptDirectory(context, entry), artifactPath)),
    );
    assert.equal(scored, 'passed');
  } finally {
    stub.restore();
  }
}, 120_000);

test('no-mode native write verified by a compound od -c read is a known-pass producer→record→scorer', async () => {
  const stub = stubOpenCode(negativeNativeOdStub);
  try {
    const context = opencodeContext();
    const entry = reasoningEntry('reasoning-no-mode-negative');
    const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
    assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
    const rebound = bindCaseEvidence(
      context.outputDir,
      entry,
      { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
      context.expectedPackageSha256,
      context.model,
      'opencode',
    );
    assert.ok(rebound.recordRef, rebound.evidenceError);
    const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
    assert.equal(record.result.evidence.independentFixtureOracle, true);
    assert.equal(record.result.evidence.fixtureOracle.bytes, 'ready');
    const scored = scoreCaseRecord(entry, record, (artifactPath: string) =>
      readFileSync(join(reasoningAttemptDirectory(context, entry), artifactPath)),
    );
    assert.equal(scored, 'passed');
  } finally {
    stub.restore();
  }
}, 120_000);

test('activated reasoning stays pending-judge (advisory) with full structural evidence', async () => {
  const stub = stubOpenCode(activatedStub({ readSection: true }));
  try {
    const context = opencodeContext();
    const entry = reasoningEntry('reasoning-evidence-update');
    const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
    assert.deepEqual(result, {
      outcome: 'evaluator-inconclusive',
      termination: 'semantic-review-required',
    });
    const rebound = bindCaseEvidence(
      context.outputDir,
      entry,
      { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
      context.expectedPackageSha256,
      context.model,
      'opencode',
    );
    assert.ok(rebound.recordRef, rebound.evidenceError);
    const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
    assert.equal(record.outcome, 'evaluator-inconclusive');
    const evidence = record.result.evidence;
    assert.equal(evidence.routeJson, true);
    assert.equal(evidence.modeHit, true);
    assert.equal(evidence.activationMatched, true);
    assert.equal(evidence.routeRawQueryMatched, true);
    assert.equal(evidence.routeCommandSucceeded, true);
    assert.equal(evidence.bootstrapCommandSucceeded, true);
    assert.equal(evidence.bootstrapBeforeRoute, true);
    assert.equal(evidence.reasoningSectionRead, true);
    assert.equal(evidence.sectionReadBeforeResult, true);
    assert.equal(evidence.independentFixtureOracle, true);
    assert.deepEqual(evidence.missingArtifacts, []);
    assert.equal(evidence.semanticReview, 'pending');
    assert.ok(evidence.commandTrace.length >= 4);
    // The advisory judge artifact is persisted by the shared flow, never a pass.
    assert.ok(
      existsSync(
        join(
          context.outputDir,
          'reasoning',
          entry.id.replaceAll(':', '--'),
          'attempt-1',
          'semantic-review.json',
        ),
      ),
    );
  } finally {
    stub.restore();
  }
}, 120_000);

test('a contaminating outer-source read stays evaluator-inconclusive through the independent scorer', async () => {
  const stub = stubOpenCode(activatedStub({ readSection: true, contaminatingRead: true }));
  try {
    const context = opencodeContext();
    const entry = reasoningEntry('reasoning-evidence-update');
    const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
    assert.deepEqual(result, {
      outcome: 'evaluator-inconclusive',
      termination: 'evidence-inconclusive',
    });
    const rebound = bindCaseEvidence(
      context.outputDir,
      entry,
      { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
      context.expectedPackageSha256,
      context.model,
      'opencode',
    );
    assert.ok(rebound.recordRef, rebound.evidenceError);
    const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
    assert.equal(record.outcome, 'evaluator-inconclusive');
    const evidence = record.result.evidence;
    assert.equal(evidence.isolation.contaminated, true);
    assert.ok(evidence.isolation.violations.length > 0);
    assert.equal(evidence.semanticReview, 'not-applicable');
    assert.equal(evidence.semanticReviewRequest, undefined);
    // The rest of the flow stays genuine: only the evidence channel is polluted.
    assert.equal(evidence.routeCommandSucceeded, true);
    assert.equal(evidence.sectionReadBeforeResult, true);
    assert.equal(evidence.independentFixtureOracle, true);
    // Contamination never reaches the semantic judge: no review artifact exists.
    assert.equal(
      existsSync(join(reasoningAttemptDirectory(context, entry), 'semantic-review.json')),
      false,
    );
  } finally {
    stub.restore();
  }
}, 120_000);

test('skipping the section read fails activated reasoning closed', async () => {
  const stub = stubOpenCode(activatedStub({ readSection: false }));
  try {
    const context = opencodeContext();
    const entry = reasoningEntry('reasoning-evidence-update');
    const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
    assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
    const rebound = bindCaseEvidence(
      context.outputDir,
      entry,
      { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
      context.expectedPackageSha256,
      context.model,
      'opencode',
    );
    assert.ok(rebound.recordRef, rebound.evidenceError);
    const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
    assert.equal(record.result.evidence.sectionReadBeforeResult, false);
  } finally {
    stub.restore();
  }
}, 120_000);

test('a route command without exit metadata never counts as succeeded', async () => {
  const stub = stubOpenCode(activatedStub({ readSection: true, omitRouteExit: true }));
  try {
    const context = opencodeContext();
    const entry = reasoningEntry('reasoning-evidence-update');
    const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
    assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
    const rebound = bindCaseEvidence(
      context.outputDir,
      entry,
      { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
      context.expectedPackageSha256,
      context.model,
      'opencode',
    );
    assert.ok(rebound.recordRef, rebound.evidenceError);
    const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
    assert.equal(record.result.evidence.routeCommandSucceeded, false);
  } finally {
    stub.restore();
  }
}, 120_000);

const knownFailCases: Array<{
  name: string;
  options: Parameters<typeof activatedStub>[0];
  check: (evidence: Record<string, unknown>) => void;
}> = [
  {
    name: 'fake-route executable',
    options: { readSection: true, routeForm: 'fake-route' },
    check: (evidence) => {
      assert.equal(evidence.routeCommandSucceeded, false);
      assert.equal(evidence.routeJson, false);
    },
  },
  {
    name: 'ambient absolute node script path',
    options: { readSection: true, routeForm: 'ambient-node' },
    check: (evidence) => {
      assert.equal(evidence.routeCommandSucceeded, false);
      assert.equal(evidence.routeJson, false);
    },
  },
  {
    name: 'echo wrapper',
    options: { readSection: true, routeForm: 'echo' },
    check: (evidence) => {
      assert.equal(evidence.routeCommandSucceeded, false);
      assert.equal(evidence.routeJson, false);
    },
  },
  {
    name: 'shell expansion form',
    options: { readSection: true, routeForm: 'expansion' },
    check: (evidence) => {
      assert.equal(evidence.routeCommandSucceeded, false);
      assert.equal(evidence.routeJson, false);
    },
  },
  {
    name: 'missing bootstrap',
    options: { readSection: true, skipBootstrap: true },
    check: (evidence) => {
      assert.equal(evidence.bootstrapCommandSucceeded, false);
      assert.equal(evidence.bootstrapBeforeRoute, false);
      assert.equal(evidence.routeCommandSucceeded, true);
    },
  },
  {
    name: 'late bootstrap after the route',
    options: { readSection: true, lateBootstrap: true },
    check: (evidence) => {
      assert.equal(evidence.bootstrapCommandSucceeded, true);
      assert.equal(evidence.bootstrapBeforeRoute, false);
      assert.equal(evidence.routeCommandSucceeded, true);
      assert.equal(evidence.sectionReadBeforeResult, true);
    },
  },
  {
    name: 'ambient section copy outside the canonical path',
    options: { readSection: true, ambientSection: true },
    check: (evidence) => {
      assert.equal(evidence.reasoningSectionRead, false);
      assert.equal(evidence.sectionReadBeforeResult, false);
    },
  },
];

test.for(knownFailCases)(
  'reasoning command evidence fails closed: $name',
  { timeout: 120_000 },
  async ({ options, check }) => {
    const stub = stubOpenCode(activatedStub(options));
    try {
      const context = opencodeContext();
      const entry = reasoningEntry('reasoning-evidence-update');
      const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
      assert.deepEqual(result, { outcome: 'behavior-failed', termination: 'completed' });
      const rebound = bindCaseEvidence(
        context.outputDir,
        entry,
        { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
        context.expectedPackageSha256,
        context.model,
        'opencode',
      );
      assert.ok(rebound.recordRef, rebound.evidenceError);
      const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
      check(record.result.evidence);
    } finally {
      stub.restore();
    }
  },
);

test('a >8KiB canonical section output with the marker past the truncation point stays a consistent pending-judge pass', {
  timeout: 120_000,
}, async () => {
  // The installed reasoning-modes.md is >8KiB and the closed-loop marker sits
  // past the byte-budget prefix cut: observer and scorer must judge exactly
  // the same persisted bytes and keep the legal read passing.
  const scenarioId = 'reasoning-closed-loop-action';
  const stub = stubOpenCode(activatedStub({ readSection: true, scenarioId }));
  try {
    const context = opencodeContext();
    const entry = reasoningEntry(scenarioId);
    const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
    assert.deepEqual(result, {
      outcome: 'evaluator-inconclusive',
      termination: 'semantic-review-required',
    });
    const rebound = bindCaseEvidence(
      context.outputDir,
      entry,
      { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
      context.expectedPackageSha256,
      context.model,
      'opencode',
    );
    assert.ok(rebound.recordRef, rebound.evidenceError);
    const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
    const evidence = record.result.evidence;
    assert.equal(evidence.reasoningSectionRead, true);
    assert.equal(evidence.sectionReadBeforeResult, true);
    assert.equal(evidence.bootstrapCommandSucceeded, true);
    assert.equal(evidence.bootstrapBeforeRoute, true);
    assert.equal(evidence.semanticReview, 'pending');
    const sectionEntry = (evidence.commandTrace as Array<{ command: string; output: string }>).find(
      ({ command }) => command.startsWith('cat '),
    );
    assert.ok(sectionEntry);
    assert.ok(Buffer.byteLength(sectionEntry.output) <= 8192);
    assert.ok(sectionEntry.output.includes('6. 闭环行动'));
    assert.ok(sectionEntry.output.includes('最小产物'));
    assert.match(sectionEntry.output, /\[TRUNCATED sha256=[a-f0-9]{64} bytes=\d+\]/u);
    // The independent scorer re-derives every boolean from the same bytes.
    const recomputed = recomputeOpenCodeReasoningEvidence(
      evidence.commandTrace,
      getReasoningScenario(scenarioId),
      evidence.resultWriteObservation,
    );
    assert.equal(recomputed.reasoningSectionRead, evidence.reasoningSectionRead);
    assert.equal(recomputed.sectionReadBeforeResult, evidence.sectionReadBeforeResult);
    assert.equal(recomputed.bootstrapCommandSucceeded, evidence.bootstrapCommandSucceeded);
    assert.equal(recomputed.bootstrapBeforeRoute, evidence.bootstrapBeforeRoute);
    assert.equal(recomputed.routeCommandSucceeded, evidence.routeCommandSucceeded);
    assert.equal(recomputed.routeRawQueryMatched, evidence.routeRawQueryMatched);
  } finally {
    stub.restore();
  }
});

test('host error events and nonzero exits stay evaluator-failed with a bounded record', async () => {
  const errorStub = `${stubPreamble}
events.push({ type: 'error', sessionID: session, part: { type: 'error', message: 'model unavailable' } });
finish();
`;
  const exitStub = `${stubPreamble}
process.exit(3);
`;
  for (const body of [errorStub, exitStub]) {
    const stub = stubOpenCode(body);
    try {
      const context = opencodeContext();
      const entry = reasoningEntry('reasoning-no-mode-negative');
      const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
      assert.deepEqual(result, { outcome: 'evaluator-failed', termination: 'evaluator-failure' });
      const rebound = bindCaseEvidence(
        context.outputDir,
        entry,
        { scenarioId: entry.id, ...result, attempts: 1, transportFailures: 0 },
        context.expectedPackageSha256,
        context.model,
        'opencode',
      );
      assert.ok(rebound.recordRef, rebound.evidenceError);
      const record = JSON.parse(readFileSync(join(context.outputDir, rebound.recordRef), 'utf8'));
      assert.equal(record.outcome, 'evaluator-failed');
      assert.equal(typeof record.result.error, 'string');
    } finally {
      stub.restore();
    }
  }
}, 180_000);

test('deadline cancellation of the disposable entry stays infra-inconclusive', async () => {
  const stub = stubOpenCode(`${stubPreamble}\nsetTimeout(() => {}, 10_000);\n`);
  try {
    const context = opencodeContext();
    const entry = reasoningEntry('reasoning-no-mode-negative');
    const result = await createOpenCodeAdapter().execute(
      entry,
      opencodeAttempt(entry, AbortSignal.timeout(30)),
      context,
    );
    assert.deepEqual(result, { outcome: 'infra-inconclusive', termination: 'transport-failure' });
  } finally {
    stub.restore();
  }
}, 120_000);

test('forwarded bare secrets never reach result, scenario, or semantic-review records', async () => {
  const previousNames = process.env.OPENCODE_EVAL_PROVIDER_ENV;
  const previousValue = process.env.OPENCODE_EVAL_API_KEY;
  process.env.OPENCODE_EVAL_PROVIDER_ENV = 'OPENCODE_EVAL_API_KEY';
  process.env.OPENCODE_EVAL_API_KEY = BARE_SECRET;
  const stub = stubOpenCode(activatedStub({ readSection: true, leakSecret: true }));
  try {
    const context = opencodeContext();
    const entry = reasoningEntry('reasoning-evidence-update');
    const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
    assert.deepEqual(result, {
      outcome: 'evaluator-inconclusive',
      termination: 'semantic-review-required',
    });
    const directory = reasoningAttemptDirectory(context, entry);
    for (const name of ['reasoning-evidence-update.json', 'result.json', 'semantic-review.json']) {
      const content = readFileSync(join(directory, name), 'utf8');
      assertSecretAbsent(content, name);
    }
    const record = JSON.parse(readFileSync(join(directory, 'result.json'), 'utf8'));
    const trace = JSON.stringify(record.result.evidence.commandTrace);
    assert.ok(
      trace.includes('[REDACTED PROVIDER SECRET]'),
      'trace must carry the redaction marker',
    );
  } finally {
    stub.restore();
    if (previousNames === undefined) delete process.env.OPENCODE_EVAL_PROVIDER_ENV;
    else process.env.OPENCODE_EVAL_PROVIDER_ENV = previousNames;
    if (previousValue === undefined) delete process.env.OPENCODE_EVAL_API_KEY;
    else process.env.OPENCODE_EVAL_API_KEY = previousValue;
  }
}, 120_000);

test('failure records stay redacted when host error text carries a forwarded secret', async () => {
  const previousNames = process.env.OPENCODE_EVAL_PROVIDER_ENV;
  const previousValue = process.env.OPENCODE_EVAL_API_KEY;
  process.env.OPENCODE_EVAL_PROVIDER_ENV = 'OPENCODE_EVAL_API_KEY';
  process.env.OPENCODE_EVAL_API_KEY = BARE_SECRET;
  const context = opencodeContext();
  const proof = join(context.outputDir, 'host-received-secret');
  const stub = stubOpenCode(`${stubPreamble}
const secret = process.env.OPENAI_COMPATIBLE_API_KEY ?? '';
fs.writeFileSync(${JSON.stringify(proof)}, secret === '' ? 'missing' : 'received');
tool('echo ' + secret, 'leaked ' + secret, 0);
events.push({ type: 'error', sessionID: session, part: { type: 'error', message: 'model unavailable ' + secret } });
finish();
`);
  try {
    const entry = reasoningEntry('reasoning-no-mode-negative');
    const result = await createOpenCodeAdapter().execute(entry, opencodeAttempt(entry), context);
    assert.deepEqual(result, { outcome: 'evaluator-failed', termination: 'evaluator-failure' });
    assert.equal(
      readFileSync(proof, 'utf8'),
      'received',
      'the Host must receive the forwarded secret',
    );
    const directory = reasoningAttemptDirectory(context, entry);
    for (const name of ['reasoning-no-mode-negative.json', 'result.json']) {
      const content = readFileSync(join(directory, name), 'utf8');
      assertSecretAbsent(content, name);
    }
    const record = JSON.parse(readFileSync(join(directory, 'result.json'), 'utf8'));
    assert.equal(record.outcome, 'evaluator-failed');
    assert.equal(typeof record.result.error, 'string');
  } finally {
    stub.restore();
    if (previousNames === undefined) delete process.env.OPENCODE_EVAL_PROVIDER_ENV;
    else process.env.OPENCODE_EVAL_PROVIDER_ENV = previousNames;
    if (previousValue === undefined) delete process.env.OPENCODE_EVAL_API_KEY;
    else process.env.OPENCODE_EVAL_API_KEY = previousValue;
  }
}, 120_000);
