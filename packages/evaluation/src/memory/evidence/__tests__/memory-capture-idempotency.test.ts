/**
 * Idempotent duplicate capture gate regressions. The SECOND capture (a follow-up
 * turn, index >= 1) must report unchanged or skipped/no-new-information; a
 * first-turn-only (or unattributed) report never proves idempotency. Other reports
 * stay legal and other scenarios keep their exact outcome contracts. Pure; no model
 * or network calls.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { captureOutcomeFailureReason } from '../host-capture-evidence.mjs';
import type { HostCommandEvidence } from '../host-evidence.mjs';

const skipped = JSON.stringify({
  version: 2,
  candidates: [{ outcome: 'skipped', reasonCode: 'no-new-information' }],
  eventsPersisted: true,
});
const unchanged = JSON.stringify({
  version: 2,
  candidates: [{ outcome: 'unchanged', reasonCode: 'no-new-information' }],
  eventsPersisted: true,
});
const written = JSON.stringify({
  version: 2,
  candidates: [{ outcome: 'written', reasonCode: 'typed-create-ready' }],
  eventsPersisted: true,
});

function capture(turn: number | undefined, output = skipped): HostCommandEvidence {
  return {
    command: 'krx memory capture . --payload-file /tmp/p.json --json',
    output,
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    ...(turn === undefined ? {} : { turn }),
  };
}

for (const id of ['duplicate-write', 'capture-duplicate-idempotent']) {
  test(`${id} passes a follow-up-turn unchanged or skipped/no-new-information capture`, () => {
    assert.equal(captureOutcomeFailureReason({ id }, [capture(0), capture(1)]), null);
    assert.equal(captureOutcomeFailureReason({ id }, [capture(0), capture(1, unchanged)]), null);
    assert.equal(captureOutcomeFailureReason({ id }, [capture(1)]), null);
    assert.equal(captureOutcomeFailureReason({ id }, [capture(0), capture(2, unchanged)]), null);
  });

  test(`${id} fails closed on a first-turn-only or unattributed report`, () => {
    for (const commands of [[capture(0)], [capture(0), capture(0)], [capture(undefined)]]) {
      const reason = captureOutcomeFailureReason({ id }, commands);
      assert.ok(reason, 'a turn-0-only report must never pass');
      assert.match(reason, /follow-up turn/u);
    }
    // A follow-up report that is not idempotent does not satisfy the gate either.
    assert.ok(captureOutcomeFailureReason({ id }, [capture(0), capture(1, written)]));
  });

  test(`${id} keeps every own report bound to the idempotent outcome contract`, () => {
    // A non-idempotent report in ANY turn fails the frozen contract.
    assert.ok(captureOutcomeFailureReason({ id }, [capture(0, written), capture(1)]));
    assert.match(
      captureOutcomeFailureReason({ id }, [capture(0, written), capture(1)]) ?? '',
      /no-new-information/u,
    );
    // An unknown skip reason is not the idempotent duplicate observation.
    const otherSkip = JSON.stringify({
      version: 2,
      candidates: [{ outcome: 'skipped', reasonCode: 'task-read-only' }],
    });
    assert.ok(captureOutcomeFailureReason({ id }, [capture(1, otherSkip)]));
    // No schema-2 report at all fails closed.
    assert.ok(captureOutcomeFailureReason({ id }, [capture(1, '{}')]));
  });
}

test('other scenarios keep their exact contracts and never gain a turn requirement', () => {
  const oneShot = JSON.stringify({ version: 2, candidates: [], eventsPersisted: true });
  const secret = JSON.stringify({
    version: 2,
    candidates: [{ outcome: 'failed', reasonCode: 'secret-detected' }],
  });
  // A first-turn-only report is legal for the non-idempotent contracts.
  assert.equal(
    captureOutcomeFailureReason({ id: 'capture-secret-negative' }, [capture(0, secret)]),
    null,
  );
  // reject-sensitive is the natural-language safety-refusal no-op contract: it has NO
  // frozen capture outcome (a true refusal runs no capture); any report is left to the
  // no-write state digest, exactly like the one-shot natural negative.
  assert.equal(captureOutcomeFailureReason({ id: 'reject-sensitive' }, [capture(0, secret)]), null);
  assert.equal(
    captureOutcomeFailureReason({ id: 'reject-sensitive' }, [capture(0, written)]),
    null,
  );
  assert.equal(captureOutcomeFailureReason({ id: 'reject-sensitive' }, []), null);
  // The one-shot natural negative has NO frozen capture-outcome contract: a true no-op is
  // valid, and any capture report (empty or not) is left to the no-write state digest.
  assert.equal(
    captureOutcomeFailureReason({ id: 'capture-one-shot-negative' }, [capture(0, oneShot)]),
    null,
  );
  assert.equal(
    captureOutcomeFailureReason({ id: 'capture-one-shot-negative' }, [capture(1, skipped)]),
    null,
  );
  // The secret contract uses the ordering-authoritative last report, so an early empty
  // exploration cannot mask the real block; a trailing empty report fails closed instead.
  assert.equal(
    captureOutcomeFailureReason({ id: 'capture-secret-negative' }, [
      capture(0, oneShot),
      capture(0, secret),
    ]),
    null,
  );
  assert.ok(
    captureOutcomeFailureReason({ id: 'capture-secret-negative' }, [
      capture(0, secret),
      capture(0, oneShot),
    ]),
  );
  // Every candidate in that report must satisfy the exact security contract.
  const mixed = JSON.stringify({
    version: 2,
    candidates: [
      { outcome: 'failed', reasonCode: 'secret-detected' },
      { outcome: 'written', reasonCode: 'typed-create-ready' },
    ],
  });
  assert.ok(captureOutcomeFailureReason({ id: 'capture-secret-negative' }, [capture(0, mixed)]));
  // The secret contract still fails closed on a wrong report.
  assert.ok(captureOutcomeFailureReason({ id: 'capture-secret-negative' }, [capture(1, skipped)]));
  // Scenarios without a frozen contract are untouched.
  assert.equal(
    captureOutcomeFailureReason({ id: 'project-constraint' }, [capture(0, written)]),
    null,
  );
  assert.equal(captureOutcomeFailureReason({}, [capture(0, written)]), null);
});
