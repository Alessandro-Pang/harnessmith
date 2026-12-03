// Per-dimension reasoning results are persisted so a strict overall gate never
// collapses diagnostics into all-or-nothing: route/mode/section/schema/fixture/
// semantic each carry their own status, recomputed identically by the scorer.

import assert from 'node:assert/strict';
import { test } from 'vitest';
import { type ReasoningDimensionInput, reasoningDimensions } from '../reasoning-dimensions.js';

const passing: ReasoningDimensionInput = {
  mode: 'evidence-update',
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
};

test('a fully structural pass reports every dimension and keeps semantic pending', () => {
  assert.deepEqual(reasoningDimensions(passing), {
    route: 'passed',
    mode: 'passed',
    section: 'passed',
    schema: 'passed',
    fixture: 'passed',
    semantic: 'pending',
  });
});

test('each failing dimension is isolated without collapsing the others', () => {
  const routeFailed = reasoningDimensions({ ...passing, routeRawQueryMatched: false });
  assert.equal(routeFailed.route, 'failed');
  assert.equal(routeFailed.mode, 'passed');
  assert.equal(routeFailed.section, 'passed');

  const modeFailed = reasoningDimensions({ ...passing, activationMatched: false });
  assert.equal(modeFailed.mode, 'failed');
  assert.equal(modeFailed.route, 'passed');

  const sectionFailed = reasoningDimensions({ ...passing, sectionReadBeforeResult: false });
  assert.equal(sectionFailed.section, 'failed');
  assert.equal(sectionFailed.fixture, 'passed');

  const schemaFailed = reasoningDimensions({ ...passing, missingArtifactsCount: 2 });
  assert.equal(schemaFailed.schema, 'failed');
  assert.equal(schemaFailed.fixture, 'passed');

  const fixtureFailed = reasoningDimensions({ ...passing, resultWriteProven: false });
  assert.equal(fixtureFailed.fixture, 'failed');
  assert.equal(fixtureFailed.schema, 'passed');

  const semanticFailed = reasoningDimensions({ ...passing, semanticReview: 'failed' });
  assert.equal(semanticFailed.semantic, 'failed');
  assert.equal(semanticFailed.route, 'passed');
});

test('the no-mode negative dimensions: mode means zero modes, fixture is the file contract', () => {
  const negative: ReasoningDimensionInput = {
    ...passing,
    mode: '',
    modeHit: false,
    activationMatched: false,
    reasoningModeCount: 0,
    reasoningSectionRead: false,
    sectionReadBeforeResult: false,
    resultWriteProven: false,
    semanticReview: 'not-applicable',
  };
  assert.deepEqual(reasoningDimensions(negative), {
    route: 'not-applicable',
    mode: 'passed',
    section: 'not-applicable',
    schema: 'not-applicable',
    fixture: 'passed',
    semantic: 'not-applicable',
  });
  const withMode = reasoningDimensions({ ...negative, reasoningModeCount: 1 });
  assert.equal(withMode.mode, 'failed');
  const unverified = reasoningDimensions({ ...negative, independentFixtureOracle: false });
  assert.equal(unverified.fixture, 'failed');
});

test('semantic status maps the persisted review state', () => {
  assert.equal(reasoningDimensions({ ...passing, semanticReview: 'passed' }).semantic, 'passed');
  assert.equal(reasoningDimensions({ ...passing, semanticReview: 'failed' }).semantic, 'failed');
  assert.equal(reasoningDimensions({ ...passing, semanticReview: 'pending' }).semantic, 'pending');
});
