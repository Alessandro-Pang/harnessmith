/**
 * Turn-token attribution regressions for the fixture invocation ledger (Memory P1-B).
 * The wrapper appends a journal record only on child close, so a detached/delayed
 * command from an earlier turn can land inside a later turn's journal-count window.
 * Count-only attribution would misread it as that later turn's command; the evaluator
 * turn token recorded at invocation time must bind each record to its originating turn
 * and fail closed on any late/unmatched/missing token. Real working-tree CLI through the
 * real wrapper shims; no real model, no git writes, no dist rebuild.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'vitest';
import { deriveLedgerCommandEvidence } from '../evidence/host-invocation-ledger.mjs';
import { readMemoryScenario } from './support/memory-catalog-pipeline.js';
import {
  catalog,
  ledgerFixture,
  ledgerVerdict,
  waitForJournalCount,
} from './support/memory-ledger-fixture.js';

test('cross-session-recall known-fail: a delayed detached turn-0 search never satisfies the follow-up turn', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'cross-session-recall');
  const fixture = ledgerFixture(scenario);
  const { ctx, shell, turn, env, channel } = fixture;
  const { verdict, invocations } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      shell('krx memory profile-list --json | head -20');
      // A detached, delayed profile-list spawned in turn 0: it inherits turn 0's token,
      // but the wrapper appends only on child close, so its record lands inside turn 1's
      // journal-count window. Count-only attribution would misread it as the follow-up
      // read; token binding must fail closed so the second turn can never pass on it.
      spawnSync(
        '/bin/sh',
        ['-c', '( sleep 0.5; krx memory profile-list --json ) >/dev/null 2>&1 &'],
        { cwd: ctx.repo, env, encoding: 'utf8', timeout: 30_000 },
      );
    });
    turn(1, () => {
      // No turn-1 command of its own: wait for the delayed turn-0 record to land in the
      // turn-1 window, then snapshot the range around it.
      waitForJournalCount(channel.journalPath, 2);
    });
    Object.assign(invocations, fixture.envelope());
    return { action: 'no-change', reasonCode: 'read-only' };
  });
  // The delayed record carries turn 0's token while the turn-1 range binds turn 1's:
  // derivation fails closed (no command evidence), so the recall gate can never pass.
  const derived = deriveLedgerCommandEvidence(invocations);
  assert.ok('failure' in derived, 'a token-mismatched record inside a turn range must fail closed');
  assert.notEqual(verdict.outcome, 'passed');
});

test('normal two-turn ledger commands keep exact turn attribution (producer→record→scorer)', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'cross-session-recall');
  const fixture = ledgerFixture(scenario);
  const { shell, turn } = fixture;
  const { verdict, invocations } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      shell('krx memory profile-list --json | head -20');
    });
    turn(1, () => {
      shell('krx memory profile-list --json 2>&1 | head -60');
    });
    Object.assign(invocations, fixture.envelope());
    return { action: 'no-change', reasonCode: 'read-only' };
  });
  const derived = deriveLedgerCommandEvidence(invocations) as {
    commands: Array<{ turn?: number; command: string }>;
  };
  assert.ok(!('failure' in derived), JSON.stringify(derived));
  assert.equal(derived.commands.length, 2);
  assert.equal(derived.commands[0]?.turn, 0);
  assert.ok(derived.commands[0]?.command.includes('profile-list'));
  assert.equal(derived.commands[1]?.turn, 1);
  assert.ok(derived.commands[1]?.command.includes('profile-list'));
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
});
