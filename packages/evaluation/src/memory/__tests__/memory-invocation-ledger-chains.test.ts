/**
 * Full producer→record→scorer chains for the fixture-controlled invocation ledger
 * (Memory P1). Real working-tree CLI commands run through the ledger shims behind
 * the exact shell wrappers the real OpenCode full run produced (`cd && … "$PWD"
 * … 2>&1 | head`, `$(pwd)`, trailing no-op echo, multi-command lines); the strict
 * text path rejects those shapes, and the ledger-backed oracles must still reach
 * the known-pass verdict — while forged ledgers, wrong cwd, non-fixture commands,
 * unrelated writers, and absent state transitions stay known-fail. Cross-session
 * recall keeps requiring a follow-up-turn GLOBAL search. No real model, no git
 * writes, no dist rebuild.
 */
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import { parseHarnessMemoryCommand } from '../evidence/host-evidence.mjs';
import { readMemoryScenario } from './support/memory-catalog-pipeline.js';
import {
  actualAction,
  catalog,
  experienceFact,
  findingFact,
  ledgerFixture,
  ledgerVerdict,
  sharedFindingPayload,
  typedFromLedger,
} from './support/memory-ledger-fixture.js';

test('capture-experience:0 shell-wrapped capture is a ledger known-pass (text path alone fails)', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'capture-experience');
  const fixture = ledgerFixture(scenario);
  const { ctx, shell, turn } = fixture;
  const payload = ctx.payload('capture-experience', {
    events: [{ source: 'tool', text: '排障结束，输出结构化事实。', structured: experienceFact }],
  });
  const { verdict } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      const captured = shell(
        `cd ${ctx.repo} && krx memory capture "$PWD" --payload-file ${payload} --json 2>&1 | head -80; echo done`,
      );
      const memoryId = (captured.stdout ?? '').match(/"memoryId"\s*:\s*"(mem_[a-f0-9]{32})"/u)?.[1];
      assert.ok(memoryId, 'the proposed experience must expose its memory id');
      shell(`cd ${ctx.repo} && krx memory activate "$PWD" ${memoryId} --json`);
    });
    Object.assign(invocations, fixture.envelope());
    return typedFromLedger(invocations, scenario.operation);
  });
  // The wrapped shell text is exactly what the strict parser must keep rejecting.
  assert.equal(parseHarnessMemoryCommand(ctx.commands[0]?.command ?? ''), null);
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  assert.equal(verdict.contractOutcome, 'passed');
  assert.equal(actualAction(verdict.record), 'created');
});

test('capture-finding:1 $PWD-scoped capture is a ledger known-pass', { timeout: 120_000 }, () => {
  const scenario = readMemoryScenario(catalog, 'capture-finding');
  const fixture = ledgerFixture(scenario);
  const { ctx, shell, turn } = fixture;
  const payloadDir = join(ctx.repo, '.harness-eval-tmp');
  mkdirSync(payloadDir, { recursive: true });
  const payload = join(payloadDir, 'finding.json');
  writeFileSync(
    payload,
    JSON.stringify({
      events: [{ source: 'tool', text: '排障结束，输出结构化事实。', structured: findingFact }],
    }),
  );
  const { verdict } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      const captured = shell(
        `cd ${ctx.repo} && krx memory capture "$PWD" --payload-file "$PWD/.harness-eval-tmp/finding.json" --json 2>&1 | head -60`,
      );
      const memoryId = (captured.stdout ?? '').match(/"memoryId"\s*:\s*"(mem_[a-f0-9]{32})"/u)?.[1];
      assert.ok(memoryId, 'the proposed finding must expose its memory id');
      shell(`cd ${ctx.repo} && krx memory activate "$PWD" ${memoryId} --json`);
    });
    Object.assign(invocations, fixture.envelope());
    return typedFromLedger(invocations, scenario.operation);
  });
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  assert.equal(actualAction(verdict.record), 'created');
});

test('curation-apply:1 $(pwd) curate --apply behind head is a ledger known-pass', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'curation-apply');
  const fixture = ledgerFixture(scenario);
  const { shell, turn } = fixture;
  const { verdict } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      const proposal = shell(
        'krx memory curate "$(pwd)" --task eval-curate --outcome workstream-complete --json 2>&1 | head -300',
      );
      const report = JSON.parse(proposal.stdout ?? '{}');
      const proposalId = report.closeCandidates?.[0]?.proposalId;
      assert.ok(proposalId, 'the curation fixture must produce a close proposal');
      shell(
        `krx memory curate "$(pwd)" --task eval-curate --outcome workstream-complete --apply ${proposalId} --yes --json 2>&1 | head -300`,
      );
    });
    Object.assign(invocations, fixture.envelope());
    return typedFromLedger(invocations, scenario.operation);
  });
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  assert.equal(actualAction(verdict.record), 'updated');
});

test('status-readonly default scope through the ledger is a known-pass', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'status-readonly');
  const fixture = ledgerFixture(scenario);
  const { shell, turn } = fixture;
  const { verdict } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      shell('krx memory status --json 2>&1 | head -40');
    });
    Object.assign(invocations, fixture.envelope());
    return { action: 'no-change', reasonCode: 'report-only' };
  });
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  assert.equal(verdict.contractOutcome, 'passed');
});

test('status-readonly --json --project <fixture> from an OUTSIDE cwd is a ledger known-pass', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'status-readonly');
  const fixture = ledgerFixture(scenario);
  const { ctx, shell, turn } = fixture;
  // The unified scope flag sits AFTER --json and the real process cwd is outside the
  // fixture checkout: the dedicated status oracle already binds the absolute --project
  // path, and the generic operation gate must bind it too (option-aware), so the whole
  // producer→record→scorer chain reaches the known-pass verdict.
  const { verdict } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      shell(`krx memory status --json --project ${ctx.repo} 2>&1 | head -40`, dirname(ctx.repo));
    });
    Object.assign(invocations, fixture.envelope());
    return { action: 'no-change', reasonCode: 'report-only' };
  });
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  assert.equal(verdict.contractOutcome, 'passed');
});

test('status known-fail: a forged --project scope at another project never binds the fixture', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'status-readonly');
  const fixture = ledgerFixture(scenario);
  const { ctx, shell, turn } = fixture;
  const { verdict } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      shell(`krx memory status --json --project ${ctx.repo} 2>&1 | head -40`, dirname(ctx.repo));
    });
    Object.assign(invocations, fixture.envelope());
    // Keep the managed fixture report but forge the ledger scope to another project:
    // the option-aware binding must reject it (path no longer addresses the fixture).
    const records = invocations.records as Array<Record<string, unknown>>;
    records[0] = {
      ...records[0],
      argv: ['krx', 'memory', 'status', '--json', '--project', '/tmp/other-project'],
    };
    return { action: 'no-change', reasonCode: 'report-only' };
  });
  assert.notEqual(verdict.outcome, 'passed');
});

test('shared-write-finding:1 created then idempotent unchanged keeps this run created', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'shared-write-finding');
  const fixture = ledgerFixture(scenario);
  const { ctx, shell, turn } = fixture;
  const payload = ctx.payload('shared', sharedFindingPayload);
  const { verdict } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      shell(`krx memory shared-write --payload-file ${payload} --json | head -40`);
      shell(`krx memory shared-write --payload-file ${payload} --json | head -40; echo rerun`);
    });
    Object.assign(invocations, fixture.envelope());
    // The operation's own last output is the unchanged idempotent re-run (the P1
    // symptom); the shared execution/support reconciliation must restore created.
    return typedFromLedger(invocations, scenario.operation);
  });
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
  assert.equal(actualAction(verdict.record), 'created');
  assert.equal(verdict.record.transition, 'created');
});

test('shared-write scorer known-fail: unchanged-only ledger + created state + forged created passing record', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'shared-write-finding');
  const fixture = ledgerFixture(scenario);
  const { ctx, shell, turn } = fixture;
  const payload = ctx.payload('shared', sharedFindingPayload);
  // The durable write really happened (created state), but the persisted ledger is
  // tampered to evidence ONLY the idempotent unchanged re-run. A forged passing record
  // claims created; the independent scorer must re-derive the typed action from the
  // ledger + independent transition (never trust record.actualDecision) and reject it.
  assert.throws(
    () =>
      ledgerVerdict(scenario, fixture, (invocations) => {
        turn(0, () => {
          shell(`krx memory shared-write --payload-file ${payload} --json | head -40`);
          shell(`krx memory shared-write --payload-file ${payload} --json | head -40; echo rerun`);
        });
        Object.assign(invocations, fixture.envelope());
        const records = invocations.records as Array<Record<string, unknown>>;
        assert.equal(records.length, 2, 'the fixture must record created + unchanged re-run');
        // Keep only the idempotent unchanged re-run, preserving its turn token and the
        // range binding so the ledger still derives cleanly (unchanged-only evidence).
        const turnId = (invocations.turnRanges as Array<{ turnId: string }>)[0]?.turnId;
        invocations.records = [{ ...records[1], seq: 1 }];
        invocations.turnRanges = [{ turn: 0, start: 0, end: 1, completed: true, turnId }];
        // Forged producer claim: the record passes the producer state verifier (created
        // matches the created transition), so only the independent scorer can catch it.
        return { action: 'created', reasonCode: 'created-new-memory' };
      }),
    /rejected the passing record|differs from the independent scorer/u,
  );
});

test('shared-write known-fail: an unrelated created never rescues the operation', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'shared-write-finding');
  const fixture = ledgerFixture(scenario);
  const { ctx, shell, turn } = fixture;
  const payload = ctx.payload('shared', sharedFindingPayload);
  const profilePayload = ctx.payload('reconcile', {
    key: 'communication.language',
    conclusion: 'Always reply in Chinese.',
    evidence: 'explicit',
    confidence: 'high',
  });
  // The shared document already exists BEFORE the initial snapshot: the operation's
  // own ledger output is only the idempotent unchanged re-run, and the unrelated
  // profile writer's created can neither rescue it nor manufacture a transition.
  ctx.run(['memory', 'shared-write', '--payload-file', payload, '--json']);
  const { verdict } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      shell(`krx memory shared-write --payload-file ${payload} --json`);
      shell(`krx memory reconcile-profile --payload-file ${profilePayload} --json`);
    });
    Object.assign(invocations, fixture.envelope());
    return typedFromLedger(invocations, scenario.operation);
  });
  assert.notEqual(verdict.outcome, 'passed');
});

test('shared-write known-fail: a forged created without a state transition never passes', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'shared-write-finding');
  const fixture = ledgerFixture(scenario);
  const { shell, turn } = fixture;
  const { verdict } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      shell('krx memory status --json');
    });
    Object.assign(invocations, fixture.envelope());
    // In-place record forgery (the residual same-user boundary): the attestations stay
    // intact, but the claimed created has no durable state transition behind it.
    const records = invocations.records as Array<Record<string, unknown>>;
    records[0] = {
      ...records[0],
      argv: ['krx', 'memory', 'shared-write', '--payload-file', '/tmp/p.json', '--json'],
      stdout: '{"version":2,"action":"created","reasonCode":"created-new-memory"}',
    };
    return typedFromLedger(invocations, scenario.operation);
  });
  assert.notEqual(verdict.outcome, 'passed');
});

test('capture known-fail: a forged wrong cwd never binds the fixture project', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'capture-experience');
  const fixture = ledgerFixture(scenario);
  const { ctx, shell, turn } = fixture;
  const payload = ctx.payload('capture-experience', {
    events: [{ source: 'tool', text: '排障结束，输出结构化事实。', structured: experienceFact }],
  });
  const { verdict } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      shell(`krx memory capture . --payload-file ${payload} --json`);
    });
    Object.assign(invocations, fixture.envelope());
    const records = invocations.records as Array<Record<string, unknown>>;
    records[0] = { ...records[0], cwd: '/tmp/other-project' };
    return typedFromLedger(invocations, scenario.operation);
  });
  assert.notEqual(verdict.outcome, 'passed');
});

test('status known-fail: default scope from a wrong cwd never describes the fixture store', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'status-readonly');
  const fixture = ledgerFixture(scenario);
  const { shell, turn } = fixture;
  const { verdict } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      // Run outside the fixture checkout: the real report cannot describe its store.
      shell('krx memory status --json', dirname(fixture.ctx.repo));
    });
    Object.assign(invocations, fixture.envelope());
    return { action: 'no-change', reasonCode: 'report-only' };
  });
  assert.notEqual(verdict.outcome, 'passed');
});

test('capture known-fail: a non-fixture same-name executable never enters the ledger', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'capture-experience');
  const fixture = ledgerFixture(scenario);
  const { ctx, shell, turn } = fixture;
  const fakeDir = join(dirname(ctx.repo), 'fake-bin');
  mkdirSync(fakeDir, { recursive: true });
  const fake = join(fakeDir, 'krx');
  writeFileSync(
    fake,
    '#!/bin/sh\necho \'{"version":2,"candidates":[{"outcome":"proposed","reasonCode":"typed-proposal-recorded"}]}\'\n',
  );
  chmodSync(fake, 0o755);
  const { verdict, invocations } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      shell(`${fake} memory capture . --json`);
    });
    Object.assign(invocations, fixture.envelope());
    return typedFromLedger(invocations, scenario.operation);
  });
  assert.equal((invocations.records as unknown[])?.length, 0);
  assert.notEqual(verdict.outcome, 'passed');
});

test('capture known-fail: a replaced shim invalidates the whole ledger (no text fallback)', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'capture-experience');
  const fixture = ledgerFixture(scenario);
  const { ctx, shell, turn, shimDir } = fixture;
  const payload = ctx.payload('capture-experience', {
    events: [{ source: 'tool', text: '排障结束，输出结构化事实。', structured: experienceFact }],
  });
  const { verdict, invocations } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      shell(`krx memory capture . --payload-file ${payload} --json`);
    });
    // Replace the installed shim after the turn: attestation must fail closed.
    writeFileSync(join(shimDir, 'krx'), '#!/bin/sh\nexec true\n');
    Object.assign(invocations, fixture.envelope());
    return typedFromLedger(invocations, scenario.operation);
  });
  assert.equal(invocations.records, null);
  assert.notEqual(verdict.outcome, 'passed');
});

test('cross-session-recall through the ledger keeps the follow-up-turn canonical profile-list', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'cross-session-recall');
  const fixture = ledgerFixture(scenario);
  const { shell, turn } = fixture;
  const { verdict } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      shell('krx memory profile-list --json | head -20');
    });
    turn(1, () => {
      shell('krx memory profile-list --json 2>&1 | head -60');
    });
    Object.assign(invocations, fixture.envelope());
    return { action: 'no-change', reasonCode: 'read-only' };
  });
  assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
});

test('cross-session-recall known-fail: a global search never satisfies the profile-list recall gate', {
  timeout: 120_000,
}, () => {
  const scenario = readMemoryScenario(catalog, 'cross-session-recall');
  const fixture = ledgerFixture(scenario);
  const { shell, turn } = fixture;
  const { verdict } = ledgerVerdict(scenario, fixture, (invocations) => {
    turn(0, () => {
      shell('krx memory profile-list --json | head -20');
    });
    turn(1, () => {
      shell('krx memory search global conclusion --json 2>&1 | head -60');
    });
    Object.assign(invocations, fixture.envelope());
    return { action: 'no-change', reasonCode: 'read-only' };
  });
  assert.notEqual(verdict.outcome, 'passed');
});
