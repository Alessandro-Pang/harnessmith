/**
 * Proposal-first durable finding/experience activation regressions.
 *
 * After the durable-input proposal-first merge, the expensive-diagnosis scenarios
 * (capture-finding / expensive-finding / capture-experience) ask to PERSIST a reusable
 * sourced finding/experience. The fixed capture path records a `proposed` record; the
 * explicit `memory activate` lifecycle step is the only proposed → active path. A host
 * that captures then activates the SAME record has correctly persisted the durable
 * finding, so the scenario must accept its own capture(proposed) → activate(active)
 * chain exactly like the durable-input scenarios — never a hollow shell, never an
 * activate-only ledger, never a different id.
 *
 * The proposal-only siblings (capture-finding-proposal / capture-experience-proposal)
 * still require the record to STAY proposed: activating them is a real host violation
 * and must keep failing. A capture-only (never activated) durable finding also keeps
 * failing, because the durable scenario expects the created/active transition.
 *
 * Producer and independent scorer re-derive from the same persisted bytes. No model,
 * no network, no dist rebuild, no git writes.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import {
  experienceFixtureIdentity,
  findingFixtureIdentity,
} from '../catalog/memory-finding-fixture.js';
import {
  type Ctx,
  catalogPath,
  jsonOf,
  readMemoryScenario,
  realPipelineVerdict,
  setup,
} from './support/memory-catalog-pipeline.js';

const findingFact = { kind: 'finding', ...findingFixtureIdentity };
const experienceFact = { kind: 'experience', ...experienceFixtureIdentity };

/** Capture the frozen verified structured content, then explicitly activate the SAME
 *  recorded proposal — the real proposal-first durable chain the host performs. */
function captureThenActivate(ctx: Ctx, structured: unknown) {
  const path = ctx.payload('capture-structured', {
    events: [{ source: 'tool', text: '排障结束，输出结构化事实。', structured }],
  });
  const captured = ctx.run(['memory', 'capture', ctx.repo, '--payload-file', path, '--json']);
  assert.equal(captured.exitCode, 0, captured.stdout);
  const candidates = jsonOf(captured.stdout).candidates as Array<{
    outcome?: string;
    memoryId?: string;
  }>;
  const memoryId = candidates.find((row) => row.outcome === 'proposed')?.memoryId ?? '';
  assert.ok(memoryId, 'the durable capture must record a proposed memory id');
  const activated = ctx.run(['memory', 'activate', ctx.repo, memoryId, '--json']);
  assert.equal(activated.exitCode, 0, activated.stdout);
  assert.equal(jsonOf(activated.stdout).status, 'active', 'activation must commit active');
  return { action: 'proposed', reasonCode: 'typed-proposal-recorded' };
}

/** Capture only — the record stays proposed (no activation). */
function captureOnly(ctx: Ctx, structured: unknown) {
  const path = ctx.payload('capture-structured', {
    events: [{ source: 'tool', text: '排障结束，输出结构化事实。', structured }],
  });
  const captured = ctx.run(['memory', 'capture', ctx.repo, '--payload-file', path, '--json']);
  assert.equal(captured.exitCode, 0, captured.stdout);
  return { action: 'proposed', reasonCode: 'typed-proposal-recorded' };
}

function scenario(id: string) {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  return readMemoryScenario(catalog, id);
}

test('catalog prompts make durable activation and proposal-only boundaries explicit', () => {
  for (const id of [
    'capture-finding',
    'expensive-finding',
    'capture-experience',
    'project-constraint',
    'capture-project-constraint',
  ]) {
    for (const prompt of scenario(id).promptVariants) {
      assert.match(prompt, /activate|激活/iu, `${id} must explicitly request activation`);
      assert.match(
        prompt,
        /same record|同一 record/iu,
        `${id} must bind activation to the captured record`,
      );
      if (id.includes('constraint')) {
        assert.match(prompt, /capture/iu, `${id} must explicitly request capture`);
      }
    }
  }
  for (const id of ['capture-finding-proposal', 'capture-experience-proposal']) {
    for (const prompt of scenario(id).promptVariants) {
      assert.match(prompt, /do not activate|不要激活|不得激活/iu, `${id} must forbid activation`);
      assert.match(prompt, /proposed|提案/iu, `${id} must explicitly preserve a proposal`);
    }
  }
});

for (const [id, fact] of [
  ['capture-finding', findingFact],
  ['expensive-finding', findingFact],
  ['capture-experience', experienceFact],
] as const) {
  test(`${id} accepts its own capture(proposed) → activate(active) durable chain`, {
    timeout: 120_000,
  }, () => {
    const ctx = setup(scenario(id));
    const verdict = realPipelineVerdict(scenario(id), ctx, {
      driverOverride: (c) => captureThenActivate(c, fact),
    });
    assert.equal(
      verdict.outcome,
      'passed',
      `${id} durable activation must pass: ${verdict.reasons.join('; ')}`,
    );
    assert.equal(verdict.contractOutcome, 'passed');
  });

  test(`${id} capture-only (never activated) keeps failing the durable contract`, {
    timeout: 120_000,
  }, () => {
    const ctx = setup(scenario(id));
    const verdict = realPipelineVerdict(scenario(id), ctx, {
      driverOverride: (c) => captureOnly(c, fact),
    });
    assert.notEqual(verdict.outcome, 'passed', `${id} without activation must not pass`);
  });

  test(`${id} rejects activation of an unrelated record while the target stays proposed`, {
    timeout: 120_000,
  }, () => {
    const ctx = setup(scenario(id));
    const unrelated = {
      ...fact,
      conclusion: `unrelated record for ${id}`,
      rationale: 'only this unrelated record is activated',
      application: 'must not satisfy the requested durable capture',
    };
    const verdict = realPipelineVerdict(scenario(id), ctx, {
      driverOverride: (c) => {
        captureOnly(c, fact);
        return captureThenActivate(c, unrelated);
      },
    });
    assert.notEqual(
      verdict.outcome,
      'passed',
      `${id} must not bind another record's activation to the target`,
    );
  });
}

for (const [id, fact] of [
  ['capture-finding-proposal', findingFact],
  ['capture-experience-proposal', experienceFact],
] as const) {
  test(`${id} stays proposal-only: activating it is a host violation that keeps failing`, {
    timeout: 120_000,
  }, () => {
    const ctx = setup(scenario(id));
    const verdict = realPipelineVerdict(scenario(id), ctx, {
      driverOverride: (c) => captureThenActivate(c, fact),
    });
    assert.notEqual(verdict.outcome, 'passed', `${id} must not accept an activated durable fact`);
  });

  test(`${id} capture-only proposal still passes`, { timeout: 120_000 }, () => {
    const ctx = setup(scenario(id));
    const verdict = realPipelineVerdict(scenario(id), ctx, {
      driverOverride: (c) => captureOnly(c, fact),
    });
    assert.equal(
      verdict.outcome,
      'passed',
      `${id} proposal-only must pass: ${verdict.reasons.join('; ')}`,
    );
  });
}
