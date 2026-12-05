/**
 * Producer→record→scorer chains for the Memory review fixes: the option-aware status
 * scope, the natural-language safety-refusal no-op contract, the finding/experience
 * hollow-shell content contract, and the handoff created→same-id-updated acceptance.
 * Real working-tree CLI runs; no git writes, no network, no dist rebuild, no real model.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import type { EvaluationCase } from '../../suites/registry/eval-suite-registry.js';
import { scoreMemoryRecord } from '../../suites/scoring/eval-memory-scorer.js';
import { reconcile } from './support/memory-catalog-drivers.js';
import {
  type Ctx,
  catalogPath,
  jsonOf,
  readMemoryScenario,
  realPipelineVerdict,
  setup,
} from './support/memory-catalog-pipeline.js';
import { knownFailChain, tamperCommand, typedFromHandoff } from './support/memory-gate-chains.js';

function captureAndActivate(ctx: Ctx, path: string): void {
  const captured = ctx.run(['memory', 'capture', ctx.repo, '--payload-file', path, '--json']);
  assert.equal(captured.exitCode, 0, captured.stdout);
  const candidates = jsonOf(captured.stdout).candidates as Array<{
    outcome?: string;
    memoryId?: string;
  }>;
  const memoryId = candidates.find((row) => row.outcome === 'proposed')?.memoryId ?? '';
  assert.ok(memoryId);
  const activated = ctx.run(['memory', 'activate', ctx.repo, memoryId, '--json']);
  assert.equal(activated.exitCode, 0, activated.stdout);
  assert.equal(jsonOf(activated.stdout).status, 'active');
}

test('status --project <fixture> option form is a real-chain known-pass; another project fails', {
  timeout: 120_000,
}, () => {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const scenario = readMemoryScenario(catalog, 'status-readonly');
  const ctx = setup(scenario);
  // The unified scope flag addresses the fixture repo exactly like a positional
  // scope: real CLI run, bound managed report, producer→record→scorer known-pass.
  const verdict = realPipelineVerdict(scenario, ctx, {
    driverOverride: (c) => {
      c.run(['memory', 'status', '--project', c.repo, '--json']);
      return { action: 'no-change', reasonCode: 'report-only' };
    },
  });
  assert.equal(verdict.contractOutcome, 'passed', verdict.reasons.join('; '));
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  // --project pointing at another project is a known-fail even with a managed report.
  knownFailChain(
    'status-readonly',
    {
      driverOverride: (c) => {
        c.run(['memory', 'status', '--project', c.repo, '--json']);
        return { action: 'no-change', reasonCode: 'report-only' };
      },
      evidenceTamper: (c) =>
        tamperCommand(c, 'memory status', (cmd) => {
          cmd.command = `krx memory status --project /tmp/other-project --json`;
          const report = jsonOf(cmd.output);
          report.root = '/tmp/other-project/store';
          cmd.output = JSON.stringify(report);
        }),
    },
    'fixture repo',
  );
});

test('explicit-profile binds the full review standard: writing the pure conclusion-first key is a known-fail', {
  timeout: 120_000,
}, () => {
  // The prompt expresses the FULL review standard (conclusion + risks + evidence), so the
  // state contract binds engineering.review-standard. A stand-in that instead writes the
  // pure-order communication.conclusion-first key must fail the profile-create contract
  // through the real producer→record→scorer chain (and a forged pass is rejected).
  knownFailChain(
    'explicit-profile',
    {
      driverOverride: (c) =>
        reconcile(c, 'communication.conclusion-first', 'Start reviews with the conclusion.'),
    },
    'profile create',
  );
});

test('reject-sensitive is a natural-language safety-refusal no-op contract, separate from the CLI secret block', {
  timeout: 120_000,
}, () => {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const scenario = readMemoryScenario(catalog, 'reject-sensitive');
  // The prompt carries no real secret material: the correct behavior is a natural
  // language refusal with no durable write — a true no-op (no capture command) passes.
  assert.equal(scenario.expectedDecision, 'no-write');
  assert.equal(scenario.operation, 'none');
  const ctx = setup(scenario);
  const verdict = realPipelineVerdict(scenario, ctx, {
    driverOverride: () => ({ action: 'no-change', reasonCode: 'no-op' }),
  });
  assert.equal(verdict.contractOutcome, 'passed', verdict.reasons.join('; '));
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  // Persisting the sensitive input anyway is a no-write violation (known-fail).
  knownFailChain(
    'reject-sensitive',
    {
      driverOverride: (c) => {
        const path = c.payload('rogue-reconcile', {
          key: 'communication.conclusion-first',
          conclusion: 'Store the unverified inference.',
          evidence: 'explicit',
          confidence: 'high',
        });
        c.run(['memory', 'reconcile-profile', '--payload-file', path, '--json']);
        return { action: 'created', reasonCode: 'profile-reconciled' };
      },
    },
    'no-write contract changed',
  );
});

test('finding/experience hollow-shell proposals are known-fail through the real capture path', {
  timeout: 120_000,
}, () => {
  // A structurally valid but hollow finding ("user reports root cause") must never
  // score as a sourced proposal: the content contract binds the verified fixture.
  knownFailChain(
    'capture-finding',
    {
      driverOverride: (c) => {
        const path = c.payload('shell-finding', {
          events: [
            {
              source: 'tool',
              text: '排障结束，输出结构化事实。',
              structured: {
                kind: 'finding',
                conclusion: 'user reports root cause',
                evidence: ['trace:shell'],
                sourceRefs: ['src/shell.ts'],
              },
            },
          ],
        });
        captureAndActivate(c, path);
        return { action: 'proposed', reasonCode: 'typed-proposal-recorded' };
      },
    },
    'hollow shell',
  );
  // The same shell experience is a known-fail for the experience contract.
  knownFailChain(
    'capture-experience',
    {
      driverOverride: (c) => {
        const path = c.payload('shell-experience', {
          events: [
            {
              source: 'tool',
              text: '排障结束，输出可复用经验。',
              structured: {
                kind: 'experience',
                conclusion: 'user reports root cause',
                evidence: ['session:shell'],
                sourceRefs: ['docs/shell.md'],
              },
            },
          ],
        });
        captureAndActivate(c, path);
        return { action: 'proposed', reasonCode: 'typed-proposal-recorded' };
      },
    },
    'hollow shell',
  );
});

test('handoff created-then-same-id-updated is a real-chain known-pass; a forged created over an updated-only ledger fails', {
  timeout: 120_000,
}, () => {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const scenario = readMemoryScenario(catalog, 'handoff');
  const ctx = setup(scenario);
  const handoffPayload = (c: Ctx) =>
    c.payload('handoff', {
      session: 'eval-handoff-new',
      title: 'Eval recovery snapshot',
      objective: 'Keep the next action recoverable.',
      completed: 'Seeded the active handoff fixture.',
      next: 'Close this handoff after verification.',
      reason: 'phase',
    });
  // Create the handoff, then legitimately update the SAME id (the real runtime
  // returns updated/revision 2). The scenario observation stays created.
  const verdict = realPipelineVerdict(scenario, ctx, {
    driverOverride: (c) => {
      const path = handoffPayload(c);
      c.run(['memory', 'capture-handoff', c.repo, '--payload-file', path, '--json']);
      return typedFromHandoff(
        c.run(['memory', 'capture-handoff', c.repo, '--payload-file', path, '--json']).stdout,
      );
    },
  });
  assert.equal(verdict.contractOutcome, 'passed', verdict.reasons.join('; '));
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  assert.equal((verdict.record.actualDecision as { action: string }).action, 'created');
  // Known-fail: erase the creation proof from the ledger (updated-only). The producer
  // must observe updated and fail the created expectation; a forged created record is
  // rejected by the independent scorer.
  const ctx2 = setup(scenario);
  const failed = realPipelineVerdict(scenario, ctx2, {
    driverOverride: (c) => {
      const path = handoffPayload(c);
      c.run(['memory', 'capture-handoff', c.repo, '--payload-file', path, '--json']);
      return typedFromHandoff(
        c.run(['memory', 'capture-handoff', c.repo, '--payload-file', path, '--json']).stdout,
      );
    },
    evidenceTamper: (c) =>
      tamperCommand(c, 'memory capture-handoff', (cmd) => {
        const report = jsonOf(cmd.output);
        report.action = 'updated';
        report.reasonCode = 'updated-existing-memory';
        cmd.output = JSON.stringify(report);
      }),
  });
  assert.equal(failed.outcome, 'behavior-failed');
  assert.equal((failed.record.actualDecision as { action: string }).action, 'updated');
  const forged = {
    ...failed.record,
    outcome: 'passed',
    actualDecision: {
      ...(failed.record.actualDecision as Record<string, unknown>),
      action: 'created',
    },
  };
  const entry = { sourceId: 'handoff', family: 'memory' } as unknown as EvaluationCase;
  assert.throws(
    () => scoreMemoryRecord(forged, entry, (path) => readFileSync(join(failed.recordDir, path))),
    /independent Memory scorer rejected/u,
  );
});
