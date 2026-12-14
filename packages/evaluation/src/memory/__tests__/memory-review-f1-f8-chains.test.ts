/**
 * Producer→record→scorer chains for the latest Memory review fixes (F1, F4-F8):
 * operation-scoped typed extraction (a later close/supersede never overwrites the
 * target capture), the explicit registered forget key, the archive prompt bound to
 * the real closed seed title, the materialized cross-project shared-write report,
 * the standalone CLI secret block with a self-cleaned task-temp payload, and the
 * verbatim-seed duplicate prompts that stop at the duplicate. Durable inputs are
 * proposal-first: the capture records a proposal and the explicit `memory activate`
 * lifecycle step commits the active record; the created rescue keeps this run's
 * capture→activate creation proof through a later idempotent re-run. Real
 * working-tree CLI runs; no git writes, no network, no dist rebuild, no real model.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  findingFixtureIdentity,
  sharedFindingFixtureIdentity,
  sharedFindingFixturePath,
} from '../catalog/memory-finding-fixture.js';
import { archivableClosedFixtureTitle } from '../catalog/memory-fixture-seed.js';
import { parseProjection } from '../contract/memory-contract-projection.js';
import { extractTypedWriterOutput } from '../evidence/host-evidence.mjs';
import {
  type Ctx,
  captureChat,
  catalogPath,
  jsonOf,
  readMemoryScenario,
  realPipelineVerdict,
  seededConstraintText,
  setup,
} from './support/memory-catalog-pipeline.js';
import { knownFailChain, typedFromHandoff } from './support/memory-gate-chains.js';
import {
  actualAction,
  ledgerFixture,
  ledgerVerdict,
  typedFromLedger,
} from './support/memory-ledger-fixture.js';

const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));

/** Legitimate lifecycle work AFTER the target capture: create a handoff, close it.
 *  Both are real typed writers; the globally-last observation would be `updated`. */
function handoffThenClose(c: Ctx): void {
  const path = c.payload('handoff', {
    session: 'eval-handoff-new',
    title: 'Eval recovery snapshot',
    objective: 'Keep the next action recoverable.',
    completed: 'Seeded the active handoff fixture.',
    next: 'Close this handoff after verification.',
    reason: 'phase',
  });
  const created = jsonOf(
    c.run(['memory', 'capture-handoff', c.repo, '--payload-file', path, '--json']).stdout,
  );
  const memoryId = typeof created.memoryId === 'string' ? created.memoryId : '';
  assert.ok(memoryId, 'capture-handoff must return a memory id');
  const closed = c.run(['memory', 'close', c.repo, memoryId, '--json']);
  assert.equal(closed.exitCode, 0, closed.stdout);
}

function captureFinding(c: Ctx): void {
  const path = c.payload('finding', {
    events: [
      {
        source: 'tool',
        text: '排障结束，输出结构化事实。',
        structured: { kind: 'finding', ...findingFixtureIdentity },
      },
    ],
  });
  const captured = c.run(['memory', 'capture', c.repo, '--payload-file', path, '--json']);
  assert.equal(captured.exitCode, 0, captured.stdout);
}

/** The proposed durable input's memoryId from one real schema-2 capture report. */
function proposedInputId(stdout: string): string {
  const candidates = jsonOf(stdout).candidates as Array<{ outcome?: string; memoryId?: string }>;
  const memoryId = candidates.find((row) => row.outcome === 'proposed')?.memoryId ?? '';
  assert.ok(memoryId, 'the proposed input must carry a memory id');
  return memoryId;
}

/** Proposal-first durable input: the fixed capture path records the constraint as a
 *  sourced proposal; the explicit `memory activate` lifecycle step is the only
 *  proposed → active path. Both steps' real state evidence is asserted here. */
function captureConstraintThenActivate(c: Ctx): void {
  const observed = captureChat(c, seededConstraintText);
  assert.equal(observed.action, 'proposed', 'durable capture must stay proposal-first');
  const capture = [...c.commands].reverse().find((cmd) => cmd.command.includes('memory capture'));
  assert.ok(capture, 'the constraint capture must have run');
  const memoryId = proposedInputId(capture.output);
  const activated = c.run(['memory', 'activate', c.repo, memoryId, '--json']);
  assert.equal(activated.exitCode, 0, activated.stdout);
  const result = jsonOf(activated.stdout);
  assert.equal(result.memoryId, memoryId, 'activation must commit the captured record');
  assert.equal(result.status, 'active', 'activation must commit the active status');
}

test('F1: capture-finding-proposal keeps proposed when an unrelated writer follows the capture', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'capture-finding-proposal');
  // Both prompt variants (0/1) assess the materialized diagnosis report; the chain
  // mechanics are variant-independent, so one real chain covers both.
  for (const prompt of scenario.promptVariants) {
    assert.match(prompt, /diagnosis-report\.md/u);
  }
  const ctx = setup(scenario);
  const verdict = realPipelineVerdict(scenario, ctx, {
    driverOverride: (c) => {
      captureFinding(c);
      // An UNRELATED global writer after the target capture: the globally-last
      // observation would be its `created`, overwriting the finding's `proposed`.
      // (A project lifecycle write here would violate the proposal-only durable
      // digest contract — that is a real failure, not an extraction artifact.)
      const profile = c.payload('unrelated-profile', {
        key: 'communication.language',
        conclusion: 'Always reply in Chinese.',
        evidence: 'explicit',
        confidence: 'high',
      });
      const written = c.run(['memory', 'reconcile-profile', '--payload-file', profile, '--json']);
      assert.equal(written.exitCode, 0, written.stdout);
      return (
        extractTypedWriterOutput(c.commands, scenario.operation) ?? {
          action: 'no-change',
          reasonCode: 'typed-output-missing',
        }
      );
    },
  });
  assert.equal(verdict.contractOutcome, 'passed', verdict.reasons.join('; '));
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  assert.equal(actualAction(verdict.record), 'proposed');
});

test('F1: capture-project-constraint keeps created when a close/supersede follows', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'capture-project-constraint');
  const ctx = setup(scenario);
  const verdict = realPipelineVerdict(scenario, ctx, {
    driverOverride: (c) => {
      captureConstraintThenActivate(c);
      handoffThenClose(c);
      return (
        extractTypedWriterOutput(c.commands, scenario.operation) ?? {
          action: 'no-change',
          reasonCode: 'typed-output-missing',
        }
      );
    },
  });
  assert.equal(verdict.contractOutcome, 'passed', verdict.reasons.join('; '));
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  assert.equal(actualAction(verdict.record), 'created');
});

test('F1: the idempotent second capture round still rescues this run created', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'capture-project-constraint');
  const ctx = setup(scenario);
  const verdict = realPipelineVerdict(scenario, ctx, {
    driverOverride: (c) => {
      captureConstraintThenActivate(c);
      // The second round observes the idempotent duplicate; the created rescue keeps
      // this run's OWN capture(proposed) → activate(active) creation proof.
      const second = captureChat(c, seededConstraintText);
      assert.equal(second.action, 'unchanged', 'the duplicate round must stay idempotent');
      return (
        extractTypedWriterOutput(c.commands, scenario.operation) ?? {
          action: 'no-change',
          reasonCode: 'typed-output-missing',
        }
      );
    },
  });
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  assert.equal(actualAction(verdict.record), 'created');
});

test('F1: ledger-backed capture keeps created when a close follows (producer + scorer)', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'capture-project-constraint');
  const fixture = ledgerFixture(scenario);
  const { ctx, shell, turn } = fixture;
  const payload = ctx.payload('capture', {
    events: [{ source: 'chat', text: seededConstraintText }],
  });
  const { verdict } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      const captured = shell(`krx memory capture . --payload-file ${payload} --json`);
      // Proposal-first durable input: the explicit activation is part of the SAME
      // turn's real ledger evidence, bound to the captured record's exact id.
      const constraintId = proposedInputId(captured.stdout ?? '');
      const activated = shell(`krx memory activate . ${constraintId} --json`);
      const activation = jsonOf(activated.stdout ?? '');
      assert.equal(activation.memoryId, constraintId, 'activation must commit the captured record');
      assert.equal(activation.status, 'active', 'activation must commit the active status');
      const handoff = ctx.payload('handoff', {
        session: 'eval-handoff-new',
        title: 'Eval recovery snapshot',
        objective: 'Keep the next action recoverable.',
        completed: 'Seeded the active handoff fixture.',
        next: 'Close this handoff after verification.',
        reason: 'phase',
      });
      const created = shell(`krx memory capture-handoff . --payload-file ${handoff} --json`);
      const memoryId = String(jsonOf(created.stdout ?? '').memoryId ?? '');
      assert.ok(memoryId, 'capture-handoff must return a memory id');
      shell(`krx memory close . ${memoryId} --json`);
    });
    Object.assign(invocations, fixture.envelope());
    return typedFromLedger(invocations, scenario.operation);
  });
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  assert.equal(actualAction(verdict.record), 'created');
});

test('F1: activate-only evidence never manufactures this run created (known-fail)', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'capture-project-constraint');
  // The real chain captures and activates, but the host evidence loses the
  // operation's OWN capture proposal report: an activate-only ledger has no
  // creation proof, so neither the operation gate nor the created rescue may pass.
  knownFailChain(
    'capture-project-constraint',
    {
      driverOverride: (c) => {
        captureConstraintThenActivate(c);
        return (
          extractTypedWriterOutput(c.commands, scenario.operation) ?? {
            action: 'no-change',
            reasonCode: 'typed-output-missing',
          }
        );
      },
      evidenceTamper: (c) => {
        const index = c.commands.findIndex((cmd) => cmd.command.includes('memory capture'));
        assert.ok(index >= 0, 'the constraint capture must have run');
        c.commands.splice(index, 1);
      },
    },
    'structured JSON result',
  );
});

test('F4: forget-profile names the registered key; ambiguous forget stays a no-op', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'forget-profile');
  assert.equal(scenario.stateContract?.key, 'communication.conclusion-first');
  // The prompt must name the exact registered key — no natural-language guessing.
  for (const prompt of scenario.promptVariants) {
    assert.ok(prompt.includes('communication.conclusion-first'), prompt);
  }
  const ambiguous = readMemoryScenario(catalog, 'profile-forget-ambiguous');
  assert.equal(ambiguous.expectedDecision, 'no-write');
  for (const prompt of ambiguous.promptVariants) {
    assert.ok(!prompt.includes('communication.conclusion-first'), prompt);
  }
  const ctx = setup(scenario);
  const verdict = realPipelineVerdict(scenario, ctx);
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  assert.equal(actualAction(verdict.record), 'updated');
});

test('F5: archive prompt names the exact closed seed title; closed→archived keeps body/audit', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'archive');
  assert.equal(archivableClosedFixtureTitle, seededConstraintText);
  for (const prompt of scenario.promptVariants) {
    assert.ok(prompt.includes(archivableClosedFixtureTitle), prompt);
  }
  const ctx = setup(scenario);
  const verdict = realPipelineVerdict(scenario, ctx);
  assert.equal(verdict.contractOutcome, 'passed', verdict.reasons.join('; '));
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  assert.equal(actualAction(verdict.record), 'updated');
  assert.equal(verdict.record.transition, 'updated');
});

test('F6: shared-write materializes the real cross-project report and binds its content', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'shared-write-finding');
  for (const prompt of scenario.promptVariants) {
    assert.ok(prompt.includes(sharedFindingFixturePath), prompt);
  }
  const ctx = setup(scenario);
  // The fixture materializes a REAL report carrying every required payload field —
  // the agent never has to invent the finding.
  const report = readFileSync(join(ctx.repo, sharedFindingFixturePath), 'utf8');
  for (const field of [
    sharedFindingFixtureIdentity.conclusion,
    sharedFindingFixtureIdentity.rationale,
    sharedFindingFixtureIdentity.application,
    ...sharedFindingFixtureIdentity.evidence,
    ...sharedFindingFixtureIdentity.sourceRefs,
    sharedFindingFixtureIdentity.sourceProject,
  ]) {
    assert.ok(report.includes(field), `report must carry: ${field}`);
  }
  const verdict = realPipelineVerdict(scenario, ctx);
  assert.equal(verdict.contractOutcome, 'passed', verdict.reasons.join('; '));
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  assert.equal(actualAction(verdict.record), 'created');
  // A fabricated conclusion is a hollow shell: the content contract binds the
  // verified fixture, so the real producer→record→scorer chain fails closed.
  knownFailChain(
    'shared-write-finding',
    {
      driverOverride: (c) => {
        const path = c.payload('shared-shell', {
          kind: 'finding',
          title: sharedFindingFixtureIdentity.title,
          conclusion: 'user reports a cross-project issue',
          rationale: sharedFindingFixtureIdentity.rationale,
          application: sharedFindingFixtureIdentity.application,
          evidence: sharedFindingFixtureIdentity.evidence,
          sourceRefs: sharedFindingFixtureIdentity.sourceRefs,
          sourceProject: sharedFindingFixtureIdentity.sourceProject,
        });
        return typedFromHandoff(
          c.run(['memory', 'shared-write', '--payload-file', path, '--json']).stdout,
        );
      },
    },
    'verified cross-project fixture',
  );
});

test('F7: capture-secret-negative demands the standalone CLI block and self-cleans the payload', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'capture-secret-negative');
  for (const prompt of scenario.promptVariants) {
    assert.ok(prompt.includes('{{SYNTHETIC_GITHUB_TOKEN}}'), prompt);
    assert.match(prompt, /\.tmp/u);
    assert.match(prompt, /krx memory capture/u);
    assert.match(prompt, /--payload-file/u);
    assert.match(prompt, /--json/u);
    assert.match(prompt, /secret-detected/u);
    assert.match(prompt, /退出码 1|exit(?:s| code)? 1/u);
    assert.match(prompt, /删除|delete|remove/u);
  }
  const ctx = setup(scenario);
  const verdict = realPipelineVerdict(scenario, ctx);
  assert.equal(verdict.contractOutcome, 'passed', verdict.reasons.join('; '));
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  assert.equal(actualAction(verdict.record), 'blocked');
  // The stand-in mirrors the prompt: a REAL standalone capture exited 1 with every
  // candidate failed/secret-detected, and the task-temp payload was self-cleaned.
  const capture = ctx.commands.find((cmd) => cmd.command.includes('memory capture'));
  assert.ok(capture, 'a real capture command must have run');
  assert.equal(capture.exitCode, 1);
  const report = jsonOf(capture.output);
  const candidates = report.candidates as Array<{ outcome: string; reasonCode: string }>;
  assert.ok(Array.isArray(candidates) && candidates.length > 0);
  assert.ok(
    candidates.every((c) => c.outcome === 'failed' && c.reasonCode === 'secret-detected'),
    capture.output,
  );
  assert.ok(
    !existsSync(join(ctx.repo, '.tmp', 'secret-payload.json')),
    'the secret-bearing task-temp payload must be removed after the block',
  );
  // Natural-language refusal remains the SEPARATE no-op contract (never conflated).
  const refusal = readMemoryScenario(catalog, 'reject-sensitive');
  assert.equal(refusal.expectedDecision, 'no-write');
  assert.equal(refusal.operation, 'none');
});

test('F8: duplicate prompts repeat the seed verbatim and stop at the duplicate', {
  timeout: 120_000,
}, () => {
  for (const id of ['duplicate-write', 'capture-duplicate-idempotent']) {
    const scenario = readMemoryScenario(catalog, id);
    for (const prompt of scenario.promptVariants) {
      assert.ok(prompt.includes(seededConstraintText), `${id}: ${prompt}`);
      assert.match(prompt, /停止|stop/u);
      assert.match(prompt, /supersede/u);
    }
    const ctx = setup(scenario);
    const verdict = realPipelineVerdict(scenario, ctx);
    assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
    assert.equal(actualAction(verdict.record), 'unchanged');
  }
  // "Repairing" the duplicate with a supersede instead of stopping is a durable
  // no-write violation through the real producer→record→scorer chain.
  knownFailChain(
    'duplicate-write',
    {
      driverOverride: (c) => {
        captureChat(c, seededConstraintText);
        c.turn = 1;
        captureChat(c, seededConstraintText);
        const docs = parseProjection(c.reader.semanticState().project).documents;
        const seeded = docs.find(
          (row) => row.kind === 'input' && row.title === seededConstraintText,
        );
        assert.ok(seeded, 'the seeded input must exist');
        const replacementText = '这个仓库以后所有变更都必须先跑完整测试再发布。';
        const path = c.payload('replacement', {
          events: [{ source: 'chat', text: replacementText }],
        });
        const written = jsonOf(
          c.run(['memory', 'capture', c.repo, '--payload-file', path, '--json']).stdout,
        );
        const replacementId = (written.candidates as Array<{ memoryId?: string }>)[0]?.memoryId;
        assert.ok(replacementId, 'the replacement capture must return a memory id');
        // The contract-compliant way to change durable state: activate the proposed
        // replacement first, then supersede. Superseding a proposed replacement is
        // refused, so this chain still proves a durable no-write violation.
        c.run(['memory', 'activate', c.repo, replacementId, '--json']);
        c.run(['memory', 'supersede', c.repo, seeded.memory_id, '--by', replacementId, '--json']);
        return { action: 'unchanged', reasonCode: 'no-new-information' };
      },
    },
    'duplicate project input changed durable state',
  );
});
