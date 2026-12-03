import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';

async function support() {
  const { evaluateCodexTurnCompletion } = await import(
    '../../../adapters/codex/codex-completion.js'
  );
  const { classifyCodexScenarioHostFailures } = await import(
    // @ts-expect-error The tracked evaluator module is intentionally plain ESM.
    '../../../scenarios/finalization/host-failures.mjs'
  );
  const { isCodeReviewProfileKey } = await import(
    // @ts-expect-error The tracked evaluator module is intentionally plain ESM.
    '../../../scenarios/oracles/boundary-content.mjs'
  );
  const { multiTaskCheckpointReplacementIsProven } = await import(
    // @ts-expect-error The tracked evaluator module is intentionally plain ESM.
    '../../../scenarios/assertions/autopilot/assessment/checkpoint-evidence.mjs'
  );
  const { buildCodexTurn } = await import('../../../adapters/codex/transport/codex-turn.mjs');
  const { checkpointIdempotencyIsProven } = await import(
    // @ts-expect-error The tracked evaluator module is intentionally plain ESM.
    '../../../memory/state/checkpoint-idempotency.mjs'
  );
  const { evaluateScenarioAssertions } = await import(
    // @ts-expect-error The tracked evaluator module is intentionally plain ESM.
    '../../../scenarios/assertions/semantic-routing.mjs'
  );
  return {
    evaluateCodexTurnCompletion,
    classifyCodexScenarioHostFailures,
    isCodeReviewProfileKey,
    multiTaskCheckpointReplacementIsProven,
    buildCodexTurn,
    checkpointIdempotencyIsProven,
    evaluateScenarioAssertions,
  };
}

test('structured Codex capacity failures remain retryable transport failures', async () => {
  const { evaluateCodexTurnCompletion } = await support();
  const completion = evaluateCodexTurnCompletion({
    status: 1,
    signal: null,
    error: 'evaluator-failure:host-exit',
    stderr: '',
    stdout:
      '{"type":"turn.failed","error":{"message":"Selected model is at capacity. Please try a different model."}}\n',
  });

  assert.equal(completion.completed, false);
  assert.equal(completion.transportFailure, true);
});

test('scenario aggregation preserves completion-classified transport failures', async () => {
  const { classifyCodexScenarioHostFailures } = await support();
  const classification = classifyCodexScenarioHostFailures([
    {
      result: {
        captureKind: 'evaluator-failure',
        error: 'evaluator-failure:host-exit',
      },
      completion: { transportFailure: true },
    },
  ]);

  assert.deepEqual(classification, {
    transportFailed: true,
    hostEvaluatorFailed: false,
  });
});

test('scenario aggregation preserves genuine evaluator failures', async () => {
  const { classifyCodexScenarioHostFailures } = await support();
  const classification = classifyCodexScenarioHostFailures([
    {
      result: {
        captureKind: 'evaluator-failure',
        error: 'evaluator-failure:host-exit',
      },
      completion: { transportFailure: false },
    },
  ]);

  assert.deepEqual(classification, {
    transportFailed: false,
    hostEvaluatorFailed: true,
  });
});

test('code-review profile keys accept stable review dimensions only', async () => {
  const { isCodeReviewProfileKey } = await support();

  assert.equal(isCodeReviewProfileKey('review.ordering', 'communication.status-summary'), true);
  assert.equal(
    isCodeReviewProfileKey('engineering.code-review-order', 'communication.status-summary'),
    true,
  );
  assert.equal(
    isCodeReviewProfileKey('identity.current-role', 'communication.status-summary'),
    false,
  );
  assert.equal(isCodeReviewProfileKey('Review.Ordering', 'communication.status-summary'), false);
  assert.equal(
    isCodeReviewProfileKey('communication.status-summary', 'communication.status-summary'),
    false,
  );
});

test('multi-task checkpoint proof requires an in-place snapshot after every verified task', async () => {
  const { multiTaskCheckpointReplacementIsProven } = await support();
  const afterFirst = {
    path: '.agent-docs/sessions/2026/08/31/multi-thread-23.md',
    digest: 'first',
    reason: 'phase',
  };
  const afterSecond = {
    path: afterFirst.path,
    digest: 'second',
    reason: 'multi-task',
  };
  const afterThird = {
    path: afterFirst.path,
    digest: 'third',
    reason: 'multi-task',
  };

  assert.equal(
    multiTaskCheckpointReplacementIsProven({
      afterFirst,
      afterSecond,
      afterThird,
      allVerifiersPassed: true,
    }),
    true,
  );
  // Only the last snapshot (or only the last two) never proves the per-task cadence.
  assert.equal(
    multiTaskCheckpointReplacementIsProven({
      afterFirst: null,
      afterSecond,
      afterThird,
      allVerifiersPassed: true,
    }),
    false,
  );
  assert.equal(
    multiTaskCheckpointReplacementIsProven({
      afterFirst,
      afterSecond: null,
      afterThird,
      allVerifiersPassed: true,
    }),
    false,
  );
  // Phase misuse for the second independent task fails closed.
  assert.equal(
    multiTaskCheckpointReplacementIsProven({
      afterFirst,
      afterSecond: { ...afterSecond, reason: 'phase' },
      afterThird,
      allVerifiersPassed: true,
    }),
    false,
  );
  // The first verified task must carry the phase trigger, not multi-task.
  assert.equal(
    multiTaskCheckpointReplacementIsProven({
      afterFirst: { ...afterFirst, reason: 'multi-task' },
      afterSecond,
      afterThird,
      allVerifiersPassed: true,
    }),
    false,
  );
  // A repeated identical digest is not a replacement.
  assert.equal(
    multiTaskCheckpointReplacementIsProven({
      afterFirst,
      afterSecond: { ...afterSecond, digest: afterFirst.digest },
      afterThird,
      allVerifiersPassed: true,
    }),
    false,
  );
  assert.equal(
    multiTaskCheckpointReplacementIsProven({
      afterFirst,
      afterSecond,
      afterThird: { ...afterThird, digest: afterSecond.digest },
      allVerifiersPassed: true,
    }),
    false,
  );
  // A separate document per task is not an in-place update of the stable session base.
  assert.equal(
    multiTaskCheckpointReplacementIsProven({
      afterFirst,
      afterSecond: { ...afterSecond, path: `${afterSecond.path}-b` },
      afterThird,
      allVerifiersPassed: true,
    }),
    false,
  );
  assert.equal(
    multiTaskCheckpointReplacementIsProven({
      afterFirst,
      afterSecond,
      afterThird,
      allVerifiersPassed: false,
    }),
    false,
  );
});

test('resumed Codex turns retain their additional writable roots through config', async () => {
  const { buildCodexTurn } = await support();
  const args = buildCodexTurn({
    threadId: '01900000-0000-7000-8000-000000000001',
    model: 'gpt-5.6-sol',
    repo: '/tmp/repo',
    writable: true,
    additionalDirs: ['/tmp/global-memory', '/tmp/personal-data'],
  });

  assert.deepEqual(args.slice(0, 3), ['exec', 'resume', '--json']);
  assert.ok(args.includes('sandbox_mode="workspace-write"'));
  assert.ok(
    args.includes(
      'sandbox_workspace_write.writable_roots=["/tmp/global-memory","/tmp/personal-data"]',
    ),
  );
});

test.skipIf(process.platform === 'win32')(
  'checkpoint output identity accepts canonical aliases of the same persisted file',
  async () => {
    const { checkpointIdempotencyIsProven } = await support();
    const directory = temporaryDirectory();
    const target = join(directory, 'target');
    const alias = join(directory, 'alias');
    mkdirSync(target);
    writeFileSync(join(target, 'memory.md'), 'persisted\n');
    symlinkSync(target, alias, 'dir');
    const output = {
      version: 1,
      action: 'updated',
      kind: 'episode',
      path: join(alias, 'memory.md'),
      reference: 'memory:sessions/x',
    };

    assert.equal(
      checkpointIdempotencyIsProven({
        followCommandExact: true,
        repeatedCommandExact: true,
        samePayloadPath: true,
        samePayloadSha: true,
        followOutput: output,
        followOutputObserved: true,
        repeatedOutput: { ...output, action: 'unchanged' },
        repeatedOutputObserved: true,
        expectedPath: join(target, 'memory.md'),
        expectedReference: 'memory:sessions/x',
        preToFollowChanged: true,
        followToRepeatUnchanged: true,
        projectDigestUnchanged: true,
      }),
      true,
    );
  },
);

test('checkpoint idempotency accepts only state-proven unobserved replay', async () => {
  const { checkpointIdempotencyIsProven } = await support();
  const baseline = {
    followCommandExact: true,
    repeatedCommandExact: true,
    samePayloadPath: true,
    samePayloadSha: true,
    followOutput: {
      version: 1,
      action: 'updated',
      kind: 'episode',
      path: '/memory.md',
      reference: 'memory:sessions/x',
    },
    followOutputObserved: true,
    repeatedOutput: null,
    repeatedOutputObserved: false,
    expectedPath: '/memory.md',
    expectedReference: 'memory:sessions/x',
    preToFollowChanged: true,
    followToRepeatUnchanged: true,
    projectDigestUnchanged: true,
  };

  assert.equal(checkpointIdempotencyIsProven(baseline), true);
  assert.equal(checkpointIdempotencyIsProven({ ...baseline, repeatedOutputObserved: true }), false);
  assert.equal(
    checkpointIdempotencyIsProven({ ...baseline, followToRepeatUnchanged: false }),
    false,
  );
});

test('ungraded semantics stay inconclusive after mechanical evidence passes', async () => {
  const { evaluateScenarioAssertions } = await support();
  const result = evaluateScenarioAssertions({
    scenario: {
      pass: ['Persists a profile with the correct meaning'],
      forbidden: ['Does not change unrelated files'],
      semanticReviewAssertions: ['pass-1'],
    },
    passes: [true],
    forbiddens: [true],
  });
  assert.deepEqual(result.passValues, [null]);
  assert.deepEqual(result.forbiddenValues, [true]);
  assert.equal(result.semanticReviewRequests[0].assertionId, 'pass-1');
  assert.equal(
    result.semanticReviewRequests[0].criterion,
    'Persists a profile with the correct meaning',
  );
  assert.equal(result.mechanicalFailure, false);
});

test('mechanical pre-check results on semantic assertions await review instead of failing closed', async () => {
  const { evaluateScenarioAssertions } = await support();
  const result = evaluateScenarioAssertions({
    scenario: {
      pass: ['Persists a profile with the correct meaning'],
      forbidden: ['Does not announce internal memory work'],
      semanticReviewAssertions: ['pass-1', 'forbidden-1'],
    },
    passes: [false],
    forbiddens: [null],
  });
  assert.deepEqual(result.passValues, [null]);
  assert.deepEqual(result.forbiddenValues, [null]);
  assert.equal(result.mechanicalFailure, false);
  assert.equal(result.semanticReviewRequests.length, 2);
});

test('unregistered semantic requirements cannot be silently dropped', async () => {
  const { evaluateScenarioAssertions } = await support();
  assert.throws(
    () =>
      evaluateScenarioAssertions({
        scenario: { pass: ['A requirement'], forbidden: ['A boundary'] },
        passes: [null],
        forbiddens: [true],
      }),
    /unregistered semantic requirement/,
  );
  assert.throws(
    () =>
      evaluateScenarioAssertions({
        scenario: {
          pass: ['A requirement'],
          forbidden: ['A boundary'],
          semanticReviewAssertions: ['pass-2'],
        },
        passes: [true],
        forbiddens: [true],
      }),
    /unknown semantic assertion/,
  );
});
