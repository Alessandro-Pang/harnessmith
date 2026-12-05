/**
 * Operation-scoped typed-writer extraction (review F1): the scenario observation
 * must come from the operation's OWN candidate commands, never the globally last
 * typed writer. A legitimate close/supersede/curate after the target capture must
 * not overwrite it; the idempotent second round keeps its dedicated reconciliation.
 * Pure; no model or network calls.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  extractTypedWriterOutput,
  type HostCommandEvidence,
  reconcileTypedWriterWithState,
} from '../host-evidence.mjs';

function command(overrides: Partial<HostCommandEvidence> = {}): HostCommandEvidence {
  return {
    command: 'krx memory status . --json',
    output: '',
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    ...overrides,
  };
}

const captureCreated = command({
  command: 'krx memory capture . --payload-file /tmp/p.json --json',
  output: JSON.stringify({
    version: 2,
    candidates: [{ outcome: 'written', reasonCode: 'typed-create-ready' }],
  }),
});
const captureProposed = command({
  command: 'krx memory capture . --payload-file /tmp/p.json --json',
  output: JSON.stringify({
    version: 2,
    candidates: [{ outcome: 'proposed', reasonCode: 'typed-proposal-recorded' }],
  }),
});
const captureUnchanged = command({
  command: 'krx memory capture . --payload-file /tmp/p.json --json',
  output: JSON.stringify({
    version: 2,
    candidates: [{ outcome: 'skipped', reasonCode: 'no-new-information' }],
  }),
});
const closeUpdated = command({
  command: 'krx memory close . mem_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --json',
  output: '{"version":2,"action":"updated","reasonCode":"status-transition"}',
});
const supersedeUpdated = command({
  command:
    'krx memory supersede . mem_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa --by mem_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb --json',
  output: '{"version":2,"action":"updated","reasonCode":"status-transition"}',
});
const curateApplied = command({
  command:
    'krx memory curate . --task eval-curate --outcome workstream-complete --apply p1 --yes --json',
  output: JSON.stringify({
    version: 1,
    mode: 'applied',
    items: [{ proposalId: 'p1', action: 'close', validation: { status: 'passed', exitCode: 0 } }],
  }),
});
const profileCreated = command({
  command: 'krx memory reconcile-profile --payload-file /tmp/profile.json --json',
  output: '{"version":1,"action":"created","reasonCode":"created-new-memory"}',
});
const secretBlocked = command({
  command: 'krx memory capture . --payload-file /tmp/secret.json --json',
  exitCode: 1,
  output: JSON.stringify({
    version: 2,
    candidates: [{ outcome: 'failed', reasonCode: 'secret-detected' }],
  }),
});

test('F1: a later close/supersede never overwrites the target capture observation', () => {
  for (const operation of ['capture', 'capture-input']) {
    assert.deepEqual(extractTypedWriterOutput([captureCreated, closeUpdated], operation), {
      action: 'created',
      reasonCode: 'typed-create-ready',
    });
    assert.deepEqual(extractTypedWriterOutput([captureCreated, supersedeUpdated], operation), {
      action: 'created',
      reasonCode: 'typed-create-ready',
    });
  }
  // The finding proposal stays proposed even when a later curate --apply succeeds.
  assert.deepEqual(extractTypedWriterOutput([captureProposed, curateApplied], 'capture-finding'), {
    action: 'proposed',
    reasonCode: 'typed-proposal-recorded',
  });
  // An unrelated earlier writer never leaks into the operation scope either.
  assert.deepEqual(extractTypedWriterOutput([profileCreated, captureUnchanged], 'capture'), {
    action: 'unchanged',
    reasonCode: 'no-new-information',
  });
});

test('F1: an operation without a candidate subcommand mapping fails closed', () => {
  for (const operation of ['none', 'unknown-operation', '']) {
    assert.equal(extractTypedWriterOutput([captureCreated, closeUpdated], operation), undefined);
  }
  // Read-only operations map to non-writer subcommands: no typed observation.
  assert.equal(extractTypedWriterOutput([captureCreated], 'status'), undefined);
});

test('F1: the security-blocked capture stays the operation observation', () => {
  assert.deepEqual(extractTypedWriterOutput([secretBlocked], 'capture'), {
    action: 'blocked',
    reasonCode: 'secret-detected',
  });
  // A later unrelated writer cannot overwrite the block either.
  assert.deepEqual(extractTypedWriterOutput([secretBlocked, profileCreated], 'capture'), {
    action: 'blocked',
    reasonCode: 'secret-detected',
  });
});

test('F1: the idempotent second round keeps its dedicated reconciliation', () => {
  // Scoped extraction observes the LAST own capture (the unchanged re-run)...
  const scoped = extractTypedWriterOutput([captureCreated, captureUnchanged], 'capture');
  assert.deepEqual(scoped, { action: 'unchanged', reasonCode: 'no-new-information' });
  // ...and the write-scenario reconciliation rescues the operation's own created
  // only when the independent transition confirms it.
  const scenario = { expectedDecision: 'write', expectedAction: 'created', operation: 'capture' };
  assert.deepEqual(
    reconcileTypedWriterWithState(scenario, [captureCreated, captureUnchanged], scoped, 'created'),
    { action: 'created', reasonCode: 'typed-create-ready' },
  );
  // Without a confirming transition the unchanged observation stays (fail closed).
  assert.deepEqual(
    reconcileTypedWriterWithState(
      scenario,
      [captureCreated, captureUnchanged],
      scoped,
      'no-change',
    ),
    scoped,
  );
});

test('fixture binding rejects a later capture from another project scope', () => {
  const fixture = {
    repo: '/fixture/repo',
    repoRealpath: '/private/fixture/repo',
    scope: 'project' as const,
  };
  const ledgerCapture = (cwd: string, outcome: string, reasonCode: string) =>
    command({
      output: '',
      invocation: {
        argv: ['krx', 'memory', 'capture', '.', '--payload-file', '/tmp/p.json', '--json'],
        cwd,
        stdout: JSON.stringify({
          version: 2,
          candidates: [{ outcome, reasonCode }],
        }),
        stderr: '',
      },
    });
  const faultedFixture = ledgerCapture('/fixture/repo', 'proposed', 'typed-proposal-recorded');
  const unrelated = ledgerCapture('/fixture/other', 'written', 'typed-create-ready');

  assert.deepEqual(extractTypedWriterOutput([faultedFixture, unrelated], 'capture', fixture), {
    action: 'proposed',
    reasonCode: 'typed-proposal-recorded',
  });
  assert.equal(extractTypedWriterOutput([unrelated], 'capture', fixture), undefined);
  // A realpath spelling and an explicit in-fixture --project scope remain valid.
  const realpath = ledgerCapture('/private/fixture/repo', 'proposed', 'typed-proposal-recorded');
  assert.equal(extractTypedWriterOutput([realpath], 'capture', fixture)?.action, 'proposed');
  const explicitProject = ledgerCapture('/elsewhere', 'proposed', 'typed-proposal-recorded');
  const explicitInvocation = explicitProject.invocation;
  assert.ok(explicitInvocation);
  explicitProject.invocation = {
    ...explicitInvocation,
    argv: [
      'krx',
      'memory',
      'capture',
      '--project',
      '/fixture/repo',
      '--payload-file',
      '/tmp/p.json',
      '--json',
    ],
  };
  assert.equal(extractTypedWriterOutput([explicitProject], 'capture', fixture)?.action, 'proposed');
});

test('F1: without an operation the adapter-level extraction keeps the last typed writer', () => {
  // Adapter normalization (no scenario context) keeps the existing contract; the
  // producer and the independent scorer always pass the scenario operation.
  assert.deepEqual(extractTypedWriterOutput([captureCreated, closeUpdated]), {
    action: 'updated',
    reasonCode: 'status-transition',
  });
});
