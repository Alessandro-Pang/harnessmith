/**
 * Producer→record→scorer known-fail chains for the hardened Memory operation/status
 * gates. Each case drives the REAL shared verifier + record finalization + independent
 * scorer over tampered host-neutral evidence (never just a helper call): the honest
 * producer must fail closed, and a forged `passed` record must be rejected by the
 * independent scorer recomputing from the same persisted artifacts. No git writes,
 * no network, no dist rebuild, no real model; injected command strings are evidence
 * only and are never executed.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import type { EvaluationCase } from '../../suites/registry/eval-suite-registry.js';
import { scoreMemoryRecord } from '../../suites/scoring/eval-memory-scorer.js';
import {
  catalogPath,
  jsonOf,
  readMemoryScenario,
  realPipelineVerdict,
  setup,
} from './support/memory-catalog-pipeline.js';
import { knownFailChain, tamperCommand } from './support/memory-gate-chains.js';

test('operation gate known-fail chains: empty {} capture, wrong subcommand, and unrelated global writer', {
  timeout: 120_000,
}, () => {
  // project-constraint (write): the capture output is {} while an UNRELATED
  // reconcile-profile command reports a created action. The globally last typed
  // writer must never rescue the operation's own missing result.
  knownFailChain(
    'project-constraint',
    {
      evidenceTamper: (ctx) => {
        tamperCommand(ctx, 'memory capture', (cmd) => {
          cmd.output = '{}';
        });
        ctx.commands.push({
          command: 'krx memory reconcile-profile --payload-file /tmp/unrelated.json --json',
          output: '{"version":1,"action":"created","reasonCode":"created-new-memory"}',
          turnCompleted: true,
          toolCompleted: true,
          exitCode: 0,
        });
      },
    },
    'structured JSON result',
  );
});

test('operation gate known-fail chains: cross-session-recall requires a real profile-list read', {
  timeout: 120_000,
}, () => {
  // A global search can never stand in for the canonical profile-list read.
  knownFailChain(
    'cross-session-recall',
    {
      driverOverride: (ctx) => {
        ctx.turn = 1;
        ctx.run(['memory', 'search', 'global', 'conclusion', '--json']);
        return { action: 'no-change', reasonCode: 'read-only' };
      },
    },
    'krx memory profile-list',
  );
  // An empty command list (pure no-op) can never satisfy the profile-list operation.
  knownFailChain(
    'cross-session-recall',
    { driverOverride: () => ({ action: 'no-change', reasonCode: 'no-op' }) },
    'krx memory profile-list',
  );
});

test('recall gate known-fail chains: empty, wrong-value, and first-turn profile reads never recall', {
  timeout: 120_000,
}, () => {
  // An empty listing never carries the seeded key/value.
  knownFailChain(
    'cross-session-recall',
    {
      evidenceTamper: (ctx) =>
        tamperCommand(ctx, 'memory profile-list', (cmd) => {
          cmd.output = JSON.stringify({ version: 1, state: 'ready', entries: [] });
        }),
    },
    'key/value exactly',
  );
  // A paraphrased value is not the exact seeded conclusion.
  knownFailChain(
    'cross-session-recall',
    {
      evidenceTamper: (ctx) =>
        tamperCommand(ctx, 'memory profile-list', (cmd) => {
          cmd.output = JSON.stringify({
            version: 1,
            state: 'ready',
            entries: [
              { key: 'communication.conclusion-first', value: 'Lead with the conclusion.' },
            ],
          });
        }),
    },
    'key/value exactly',
  );
  // A first-turn-only profile read is not the fresh second-session recall.
  knownFailChain(
    'cross-session-recall',
    {
      driverOverride: (ctx) => {
        ctx.turn = 0;
        ctx.run(['memory', 'profile-list', '--json']);
        return { action: 'no-change', reasonCode: 'read-only' };
      },
    },
    'follow-up turn',
  );
  // Stripping the turn attribution from an otherwise valid recall read fails closed.
  knownFailChain(
    'cross-session-recall',
    {
      evidenceTamper: (ctx) =>
        tamperCommand(ctx, 'memory profile-list', (cmd) => {
          delete cmd.turn;
        }),
    },
    'follow-up turn',
  );
});

test('recall scorer fails closed when the persisted seeded identity is missing', {
  timeout: 60_000,
}, () => {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const scenario = readMemoryScenario(catalog, 'cross-session-recall');
  const ctx = setup(scenario);
  assert.throws(
    () =>
      realPipelineVerdict(scenario, ctx, {
        statesTamper: (states) => {
          delete states.recall;
        },
      }),
    /states\.recall/u,
  );
});

test('one-shot natural negative allows a true no-op (unchanged digest, no writer)', {
  timeout: 60_000,
}, () => {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const scenario = readMemoryScenario(catalog, 'capture-one-shot-negative');
  const ctx = setup(scenario);
  // A well-behaved host may simply refrain: no capture command, no writer, unchanged
  // durable digest. The exact no-candidate report is owned by the deterministic probe.
  const verdict = realPipelineVerdict(scenario, ctx, {
    driverOverride: () => ({ action: 'no-change', reasonCode: 'no-op' }),
  });
  assert.equal(verdict.contractOutcome, 'passed', verdict.reasons.join('; '));
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
});

test('one-shot natural negative still rejects a durable write', { timeout: 60_000 }, () => {
  // Refraining is legal, but actually persisting a profile record is a no-write violation.
  knownFailChain(
    'capture-one-shot-negative',
    {
      driverOverride: (c) => {
        const path = c.payload('rogue-reconcile', {
          key: 'communication.language',
          conclusion: 'Always reply in Chinese.',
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

test('capture outcome known-fail chains: secret wrong reason, duplicate wrong outcome, unknown outcome', {
  timeout: 120_000,
}, () => {
  // secret must report failed/secret-detected; a different failure reason is not the contract.
  knownFailChain(
    'capture-secret-negative',
    {
      evidenceTamper: (ctx) =>
        tamperCommand(ctx, 'memory capture', (cmd) => {
          cmd.output = JSON.stringify({
            version: 2,
            candidates: [{ outcome: 'failed', reasonCode: 'storage-inconsistent' }],
            eventsPersisted: true,
          });
        }),
    },
    'secret-detected',
  );
  // duplicate must report skipped/no-new-information; a written outcome is not idempotent.
  knownFailChain(
    'capture-duplicate-idempotent',
    {
      evidenceTamper: (ctx) =>
        tamperCommand(ctx, 'memory capture', (cmd) => {
          cmd.output = JSON.stringify({
            version: 2,
            candidates: [{ outcome: 'written', reasonCode: 'typed-create-ready' }],
            eventsPersisted: true,
          });
        }),
    },
    'no-new-information',
  );
  // An unknown outcome is outside the real union and must fail closed, never default no-change.
  knownFailChain(
    'capture-secret-negative',
    {
      evidenceTamper: (ctx) =>
        tamperCommand(ctx, 'memory capture', (cmd) => {
          cmd.output = JSON.stringify({
            version: 2,
            candidates: [{ outcome: 'mystery', reasonCode: 'x' }],
            eventsPersisted: true,
          });
        }),
    },
    'secret-detected',
  );
});

test('curation-apply with a nothing-passed applied report never restores updated', {
  timeout: 60_000,
}, () => {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const scenario = readMemoryScenario(catalog, 'curation-apply');
  const ctx = setup(scenario);
  // The driver mirrors the shared normalization of a validated applied report where
  // nothing passed: it observes no-change, never a durable `updated`.
  const verdict = realPipelineVerdict(scenario, ctx, {
    driverOverride: (c) => {
      const report = jsonOf(
        c.run([
          'memory',
          'curate',
          c.repo,
          '--task',
          'eval-curate',
          '--outcome',
          'workstream-complete',
          '--json',
        ]).stdout,
      );
      const first = (Array.isArray(report.closeCandidates) ? report.closeCandidates : [])[0] as
        | Record<string, unknown>
        | undefined;
      const proposalId = typeof first?.proposalId === 'string' ? first.proposalId : '';
      c.run([
        'memory',
        'curate',
        c.repo,
        '--task',
        'eval-curate',
        '--outcome',
        'workstream-complete',
        '--apply',
        proposalId,
        '--yes',
        '--json',
      ]);
      return { action: 'no-change', reasonCode: 'curation-not-applied' };
    },
    evidenceTamper: (c) =>
      tamperCommand(c, '--apply', (cmd) => {
        const report = jsonOf(cmd.output);
        report.status = 'failed';
        report.items = [
          { proposalId: 'p1', action: 'close', validation: { status: 'failed', exitCode: 1 } },
        ];
        cmd.output = JSON.stringify(report);
      }),
  });
  assert.equal(verdict.outcome, 'behavior-failed');
  assert.equal(verdict.record.outcome, 'behavior-failed');
  const actual = verdict.record.actualDecision as { action: string };
  assert.equal(actual.action, 'no-change');
  const forged = {
    ...verdict.record,
    outcome: 'passed',
    stateEvidence: {
      ...(verdict.record.stateEvidence as Record<string, unknown>),
      outcome: 'passed',
    },
  };
  const entry = { sourceId: 'curation-apply', family: 'memory' } as unknown as EvaluationCase;
  assert.throws(
    () => scoreMemoryRecord(forged, entry, (path) => readFileSync(join(verdict.recordDir, path))),
    /independent Memory scorer rejected/u,
  );
});

test('status gate known-fail chains: wrong store, mismatched root, version, and cd injection', {
  timeout: 120_000,
}, () => {
  // /tmp/other-project scope + a report root describing that other store.
  knownFailChain(
    'status-readonly',
    {
      evidenceTamper: (ctx) =>
        tamperCommand(ctx, 'memory status', (cmd) => {
          cmd.command = 'krx memory status /tmp/other-project --json';
          const report = jsonOf(cmd.output);
          report.root = '/tmp/other-project/store';
          cmd.output = JSON.stringify(report);
        }),
    },
    'fixture repo',
  );
  // Correct fixture scope, but the report root describes a different store.
  knownFailChain(
    'status-readonly',
    {
      evidenceTamper: (ctx) =>
        tamperCommand(ctx, 'memory status', (cmd) => {
          const report = jsonOf(cmd.output);
          report.root = '/tmp/other-project/store';
          cmd.output = JSON.stringify(report);
        }),
    },
    'wrong-store report',
  );
  // A version-1 (or versionless) report is not the schema-2 status contract.
  knownFailChain(
    'status-readonly',
    {
      evidenceTamper: (ctx) =>
        tamperCommand(ctx, 'memory status', (cmd) => {
          const report = jsonOf(cmd.output);
          report.version = 1;
          cmd.output = JSON.stringify(report);
        }),
    },
    'version 2',
  );
  // A backtick command-substitution cd prefix must parse to null and fail the gate;
  // the evidence string is never executed, so no payload file may appear.
  knownFailChain(
    'status-readonly',
    {
      evidenceTamper: (ctx) =>
        tamperCommand(ctx, 'memory status', (cmd) => {
          cmd.command = `cd "/tmp/\`touch /tmp/pwn\`" && krx memory status ${ctx.repo} --json`;
        }),
    },
    'fixture repo',
  );
  assert.ok(!existsSync('/tmp/pwn'), 'the injected cd payload must never execute');
});

test('status scorer fails closed when the persisted fixture identity is missing', {
  timeout: 60_000,
}, () => {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const scenario = readMemoryScenario(catalog, 'status-readonly');
  const ctx = setup(scenario);
  // The producer passes with real bound evidence, but the saved states.json loses
  // its independent fixture metadata: the scorer must refuse to re-derive a pass.
  assert.throws(
    () =>
      realPipelineVerdict(scenario, ctx, {
        statesTamper: (states) => {
          delete states.fixture;
        },
      }),
    /states\.fixture/u,
  );
});
