/**
 * Cross-session-recall profile gate regressions. Schema 2 keeps the canonical profile
 * in `profile_entries` (not a searchable document body), so recall is proven by a
 * follow-up-turn `krx memory profile-list --json` whose OWN output carries the seeded
 * profile key/value EXACTLY — not by a global search and not by a duplicate searchable
 * carrier. Global search is covered by separate CLI/Runtime tests. Empty listings,
 * wrong/partial values, search impersonation, first-turn-only reads, and missing turn
 * attribution all fail closed. Pure; no model or network calls.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { HostCommandEvidence } from '../host-evidence.mjs';
import { verifyRecallProfileEvidence } from '../host-recall-evidence.mjs';

const identity = {
  profileKey: 'communication.conclusion-first',
  conclusion: 'Start reviews with the conclusion.',
};
const seededEntry = { key: identity.profileKey, value: identity.conclusion };

function listing(entries: Array<{ key: string; value: string }>): string {
  return JSON.stringify({ version: 1, state: 'ready', entries });
}

function command(overrides: Partial<HostCommandEvidence> = {}): HostCommandEvidence {
  return {
    command: 'krx memory profile-list --json',
    output: listing([seededEntry]),
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    turn: 1,
    ...overrides,
  };
}

test('recall passes only a follow-up-turn profile-list carrying the exact seeded key/value', () => {
  assert.deepEqual(verifyRecallProfileEvidence([command()], identity), {
    passed: true,
    reasons: [],
  });
  // A later turn (>= 1) also satisfies the fresh follow-up session requirement.
  assert.equal(verifyRecallProfileEvidence([command({ turn: 2 })], identity).passed, true);
  // Extra unrelated entries do not invalidate the exact seeded entry.
  assert.equal(
    verifyRecallProfileEvidence(
      [
        command({
          output: listing([{ key: 'communication.language', value: 'Chinese' }, seededEntry]),
        }),
      ],
      identity,
    ).passed,
    true,
  );
});

test('recall fails closed on empty, search-impersonation, first-turn, or unattributed reads', () => {
  const noTurn = command();
  delete noTurn.turn;
  const failures: Array<{ name: string; commands: HostCommandEvidence[] }> = [
    { name: 'empty evidence', commands: [] },
    {
      name: 'global search impersonation',
      commands: [
        command({
          command: 'krx memory search global conclusion --json',
          output: '{"version":1,"query":"conclusion","matches":[],"retrieval":{"usedMode":"scan"}}',
        }),
      ],
    },
    { name: 'first turn only', commands: [command({ turn: 0 })] },
    { name: 'missing turn attribution', commands: [noTurn] },
    { name: 'failed exit', commands: [command({ exitCode: 2 })] },
    { name: 'incomplete tool', commands: [command({ toolCompleted: false })] },
    { name: 'incomplete turn', commands: [command({ turnCompleted: false })] },
    { name: 'empty listing', commands: [command({ output: listing([]) })] },
    { name: 'arbitrary JSON', commands: [command({ output: '{}' })] },
  ];
  for (const { name, commands } of failures) {
    const result = verifyRecallProfileEvidence(commands, identity);
    assert.equal(result.passed, false, name);
    assert.ok(result.reasons.length > 0, name);
  }
});

test('recall rejects a wrong key, a partial/wrong value, or a non-ready listing', () => {
  // A different key is not the seeded preference.
  assert.equal(
    verifyRecallProfileEvidence(
      [
        command({
          output: listing([{ key: 'communication.language', value: identity.conclusion }]),
        }),
      ],
      identity,
    ).passed,
    false,
  );
  // The right key but a paraphrased value is not the exact seeded conclusion.
  assert.equal(
    verifyRecallProfileEvidence(
      [
        command({
          output: listing([{ key: identity.profileKey, value: 'Lead with the conclusion.' }]),
        }),
      ],
      identity,
    ).passed,
    false,
  );
  // A key-only entry without the value never proves the exact key/value recall.
  assert.equal(
    verifyRecallProfileEvidence(
      [
        command({
          output: JSON.stringify({
            version: 1,
            state: 'ready',
            entries: [{ key: identity.profileKey }],
          }),
        }),
      ],
      identity,
    ).passed,
    false,
  );
  // An uninitialized/non-ready listing is not the seeded profile.
  assert.equal(
    verifyRecallProfileEvidence(
      [command({ output: JSON.stringify({ version: 1, state: 'uninitialized', entries: [] }) })],
      identity,
    ).passed,
    false,
  );
});

test('recall fails closed on a malformed identity', () => {
  assert.equal(verifyRecallProfileEvidence([command()], undefined as never).passed, false);
  assert.equal(
    verifyRecallProfileEvidence([command()], { ...identity, profileKey: '' }).passed,
    false,
  );
  assert.equal(
    verifyRecallProfileEvidence([command()], { ...identity, conclusion: '' }).passed,
    false,
  );
});
