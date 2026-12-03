// Scenario preflight proves every exact prompt/schema/fixture is self-consistent
// before any host turn runs: kebab-case contracts, the published schema/example,
// the documented section, shell-quotable prompts, and (with a candidate route
// probe) the exact routability of every prompt at its declared activation.

import assert from 'node:assert/strict';
import { test } from 'vitest';
import { preflightReasoningScenario, preflightReasoningScenarios } from '../reasoning-preflight.js';
import { getReasoningScenario, reasoningScenarioManifest } from '../reasoning-scenarios.js';
import type { ReasoningScenario } from '../reasoning-types.js';

test('every catalog scenario passes the static self-consistency preflight', () => {
  const report = preflightReasoningScenarios({});
  assert.deepEqual(report.problems, []);
  assert.equal(report.ok, true);
});

test('the route probe confirms every exact prompt at its declared activation', () => {
  // A deterministic probe mirroring the published routing contract: the real
  // candidate probe runs in the production flow; here the contract is bound.
  const probe = (prompt: string) => {
    for (const { id, mode, activation } of reasoningScenarioManifest) {
      const scenario = getReasoningScenario(id);
      if (scenario.prompt === prompt) {
        return {
          rawQuery: [prompt],
          reasoningModes: mode ? [{ mode, activation }] : [],
        };
      }
    }
    throw new Error('unknown prompt');
  };
  const report = preflightReasoningScenarios({ routeReport: probe });
  assert.deepEqual(report.problems, []);
  assert.equal(report.ok, true);
});

test('a drifted required-artifact set fails preflight', () => {
  const scenario: ReasoningScenario = {
    ...getReasoningScenario('reasoning-evidence-update'),
    requiredArtifacts: ['hypotheses'],
  };
  const report = preflightReasoningScenario(scenario, {});
  assert.equal(report.ok, false);
  assert.ok(report.problems.some((problem) => /required/u.test(problem)));
});

test('a camelCase fixture output drift fails preflight', () => {
  const base = getReasoningScenario('reasoning-evidence-update');
  const scenario: ReasoningScenario = {
    ...base,
    fixture: { ...base.fixture, output: { nextVerification: 'measure' } },
  };
  const report = preflightReasoningScenario(scenario, {});
  assert.equal(report.ok, false);
  assert.ok(report.problems.some((problem) => /kebab-case|example/u.test(problem)));
});

test('a prompt that is not shell-quotable fails preflight', () => {
  const base = getReasoningScenario('reasoning-evidence-update');
  const scenario: ReasoningScenario = { ...base, prompt: `${base.prompt} $(cat secret)` };
  const report = preflightReasoningScenario(scenario, {});
  assert.equal(report.ok, false);
  assert.ok(report.problems.some((problem) => /quotable/u.test(problem)));
});

test('a route probe reporting the wrong activation fails preflight', () => {
  const scenario = getReasoningScenario('reasoning-evidence-update');
  const report = preflightReasoningScenario(scenario, {
    routeReport: () => ({
      rawQuery: [scenario.prompt],
      reasoningModes: [{ mode: 'evidence-update', activation: 'explicit' }],
    }),
  });
  assert.equal(report.ok, false);
  assert.ok(report.problems.some((problem) => /activation/u.test(problem)));
});

test('a route probe reporting no mode fails the activated preflight', () => {
  const scenario = getReasoningScenario('reasoning-evidence-update');
  const report = preflightReasoningScenario(scenario, {
    routeReport: () => ({ rawQuery: [scenario.prompt], reasoningModes: [] }),
  });
  assert.equal(report.ok, false);
  assert.ok(report.problems.some((problem) => /mode/u.test(problem)));
});

test('the negative probe must report zero modes', () => {
  const scenario = getReasoningScenario('reasoning-no-mode-negative');
  const ok = preflightReasoningScenario(scenario, {
    routeReport: () => ({ rawQuery: [scenario.prompt], reasoningModes: [] }),
  });
  assert.equal(ok.ok, true);
  const drifted = preflightReasoningScenario(scenario, {
    routeReport: () => ({
      rawQuery: [scenario.prompt],
      reasoningModes: [{ mode: 'evidence-update', activation: 'inferred' }],
    }),
  });
  assert.equal(drifted.ok, false);
});

test('an unavailable route probe fails closed, never silently skipped', () => {
  const scenario = getReasoningScenario('reasoning-evidence-update');
  const report = preflightReasoningScenario(scenario, {
    routeReport: () => {
      throw new Error('candidate unavailable');
    },
  });
  assert.equal(report.ok, false);
  assert.ok(report.problems.some((problem) => /route-probe/u.test(problem)));
});

test('a rawQuery drift in the probe report fails preflight', () => {
  const scenario = getReasoningScenario('reasoning-evidence-update');
  const report = preflightReasoningScenario(scenario, {
    routeReport: () => ({
      rawQuery: ['a different query'],
      reasoningModes: [{ mode: 'evidence-update', activation: 'inferred' }],
    }),
  });
  assert.equal(report.ok, false);
  assert.ok(report.problems.some((problem) => /rawQuery/u.test(problem)));
});
