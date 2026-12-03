/**
 * Shared schema-2 capture outcome normalization regressions. The capture path accepts
 * only the real terminal outcome union; an unknown outcome fails closed (null) and is
 * never defaulted to no-change. `skipped`/`no-new-information` is the idempotent
 * duplicate observation. The validated curation applied report restores `updated`
 * only when at least one item passed. Pure; no model or network calls.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  curationAppliedActionFromPayload,
  curationAppliedItemFailureReason,
  extractTypedWriterOutput,
  type HostCommandEvidence,
  typedActionFromPayload,
} from '../host-evidence.mjs';

const capture = (candidates: unknown[]) => ({ version: 2, candidates, eventsPersisted: true });

test('capture normalization maps the real terminal outcome union', () => {
  assert.deepEqual(
    typedActionFromPayload(capture([{ outcome: 'written', reasonCode: 'typed-create-ready' }])),
    { action: 'created', reasonCode: 'typed-create-ready' },
  );
  assert.deepEqual(
    typedActionFromPayload(
      capture([{ outcome: 'proposed', reasonCode: 'typed-proposal-recorded' }]),
    ),
    { action: 'proposed', reasonCode: 'typed-proposal-recorded' },
  );
  assert.deepEqual(
    typedActionFromPayload(capture([{ outcome: 'unchanged', reasonCode: 'no-new-information' }])),
    { action: 'unchanged', reasonCode: 'no-new-information' },
  );
  assert.deepEqual(
    typedActionFromPayload(capture([{ outcome: 'failed', reasonCode: 'secret-detected' }])),
    { action: 'blocked', reasonCode: 'secret-detected' },
  );
  // Idempotent duplicate: skipped/no-new-information observes unchanged.
  assert.deepEqual(
    typedActionFromPayload(capture([{ outcome: 'skipped', reasonCode: 'no-new-information' }])),
    { action: 'unchanged', reasonCode: 'no-new-information' },
  );
  // Other known skip reasons observe no durable write.
  assert.deepEqual(
    typedActionFromPayload(capture([{ outcome: 'skipped', reasonCode: 'task-read-only' }])),
    { action: 'no-change', reasonCode: 'task-read-only' },
  );
  // Empty candidate set is the one-shot no-candidate observation.
  assert.deepEqual(typedActionFromPayload(capture([])), {
    action: 'no-change',
    reasonCode: 'no-candidate',
  });
});

test('capture normalization fails closed on any outcome outside the real union', () => {
  for (const outcome of ['mystery', 'discovered', 'created', 'updated', 'blocked', '', 123, null]) {
    assert.equal(
      typedActionFromPayload(capture([{ outcome, reasonCode: 'x' }])),
      null,
      String(outcome),
    );
  }
  // A known first candidate cannot rescue an unknown later candidate.
  assert.equal(
    typedActionFromPayload(
      capture([
        { outcome: 'written', reasonCode: 'ok' },
        { outcome: 'mystery', reasonCode: 'x' },
      ]),
    ),
    null,
  );
  // A non-object candidate is not a typed observation.
  assert.equal(typedActionFromPayload(capture(['written'])), null);
});

test('extractTypedWriterOutput never defaults an unknown capture outcome to no-change', () => {
  const command = (output: string): HostCommandEvidence => ({
    command: 'krx memory capture . --payload-file /tmp/p.json --json',
    output,
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
  });
  assert.equal(
    extractTypedWriterOutput([
      command(JSON.stringify(capture([{ outcome: 'mystery', reasonCode: 'x' }]))),
    ]),
    undefined,
  );
  assert.deepEqual(
    extractTypedWriterOutput([
      command(JSON.stringify(capture([{ outcome: 'written', reasonCode: 'typed-create-ready' }]))),
    ]),
    { action: 'created', reasonCode: 'typed-create-ready' },
  );
  assert.deepEqual(extractTypedWriterOutput([command(JSON.stringify(capture([])))]), {
    action: 'no-change',
    reasonCode: 'no-candidate',
  });
});

test('curation applied report restores updated only from a validated passed item', () => {
  const applied = (items: unknown[]) => ({ version: 1, mode: 'applied', items });
  assert.deepEqual(
    curationAppliedActionFromPayload(applied([{ validation: { status: 'passed', exitCode: 0 } }])),
    { action: 'updated', reasonCode: 'curation-applied' },
  );
  assert.deepEqual(
    curationAppliedActionFromPayload(applied([{ validation: { status: 'failed', exitCode: 1 } }])),
    { action: 'no-change', reasonCode: 'curation-not-applied' },
  );
  // Malformed reports fail closed (null), never a guessed action.
  assert.equal(curationAppliedActionFromPayload(applied([])), null);
  assert.equal(curationAppliedActionFromPayload(applied([{ validation: null }])), null);
  assert.equal(curationAppliedActionFromPayload(applied([{ validation: { status: 1 } }])), null);
  assert.equal(
    curationAppliedActionFromPayload({ version: 1, mode: 'proposal-only', items: [] }),
    null,
  );
  assert.equal(
    curationAppliedActionFromPayload({
      version: 2,
      mode: 'applied',
      items: [{ validation: { status: 'passed' } }],
    }),
    null,
  );
});

test('curation applied validation must be complete and consistent (passed⇔0, failed⇔non-zero, inconclusive⇔null)', () => {
  const applied = (items: unknown[]) => ({ version: 1, mode: 'applied', items });
  // Contradictory status/exitCode pairs fail closed (null), never a guessed action.
  for (const validation of [
    { status: 'passed', exitCode: 1 },
    { status: 'passed', exitCode: null },
    { status: 'failed', exitCode: 0 },
    { status: 'failed', exitCode: null },
    { status: 'inconclusive', exitCode: 0 },
    { status: 'inconclusive', exitCode: 1 },
  ]) {
    assert.equal(
      curationAppliedActionFromPayload(applied([{ validation }])),
      null,
      JSON.stringify(validation),
    );
    assert.ok(curationAppliedItemFailureReason({ validation }));
  }
  // Malformed shapes fail closed: missing/non-integer exitCode, unknown status.
  for (const validation of [
    { status: 'passed' },
    { status: 'passed', exitCode: '0' },
    { status: 'passed', exitCode: 0.5 },
    { status: 'ok', exitCode: 0 },
    { status: 'inconclusive' },
  ]) {
    assert.equal(
      curationAppliedActionFromPayload(applied([{ validation }])),
      null,
      JSON.stringify(validation),
    );
  }
  assert.ok(curationAppliedItemFailureReason(null));
  assert.ok(curationAppliedItemFailureReason({ validation: null }));
  assert.ok(curationAppliedItemFailureReason({ validation: { status: 'passed', exitCode: 0.5 } }));
  // A well-formed inconclusive item is valid but observes no durable apply.
  assert.equal(
    curationAppliedItemFailureReason({ validation: { status: 'inconclusive', exitCode: null } }),
    null,
  );
  assert.deepEqual(
    curationAppliedActionFromPayload(
      applied([{ validation: { status: 'inconclusive', exitCode: null } }]),
    ),
    { action: 'no-change', reasonCode: 'curation-not-applied' },
  );
  // A contradictory item invalidates the whole report even beside a passed item.
  assert.equal(
    curationAppliedActionFromPayload(
      applied([
        { validation: { status: 'passed', exitCode: 0 } },
        { validation: { status: 'failed', exitCode: 0 } },
      ]),
    ),
    null,
  );
});

test('extractTypedWriterOutput never counts a contradictory curate --apply report', () => {
  const command = (output: string): HostCommandEvidence => ({
    command:
      'krx memory curate . --task t --outcome workstream-complete --apply sha256:x --yes --json',
    output,
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
  });
  assert.equal(
    extractTypedWriterOutput([
      command(
        JSON.stringify({
          version: 1,
          mode: 'applied',
          items: [{ validation: { status: 'passed', exitCode: 1 } }],
        }),
      ),
    ]),
    undefined,
  );
  assert.deepEqual(
    extractTypedWriterOutput([
      command(
        JSON.stringify({
          version: 1,
          mode: 'applied',
          items: [{ validation: { status: 'passed', exitCode: 0 } }],
        }),
      ),
    ]),
    { action: 'updated', reasonCode: 'curation-applied' },
  );
});
