/**
 * Independent recall-profile oracle for the cross-session-recall scenario. Schema 2
 * keeps the canonical profile in the global root's `profile_entries` (not a searchable
 * document body), so the scenario claims a later fresh session READS the persisted
 * preference through the standalone read-only `krx memory profile-list --json` CLI and
 * follows it. The oracle therefore requires a completed profile-list command in a
 * follow-up turn whose OWN output carries the independently seeded profile key/value
 * EXACTLY. A global search is NOT this claim (global search is covered by separate
 * CLI/Runtime tests), and there is no duplicate searchable recall carrier. The expected
 * identity is independent fixture metadata (resolved read-only from the seeded global
 * store and persisted in states.json), never derived from model output. Fail-closed.
 */
import { parseSingleJsonObject } from '../../scenarios/support/command-tokens.mjs';
import { commandIdentity, commandTypedOutput, isSuccessfulCommand } from './host-command-parse.mjs';

/**
 * @param {unknown} value
 * @returns {value is { profileKey: string, conclusion: string }}
 */
function isRecallIdentity(value) {
  if (value === null || typeof value !== 'object') return false;
  const identity = /** @type {Record<string, unknown>} */ (value);
  return ['profileKey', 'conclusion'].every(
    (field) => typeof identity[field] === 'string' && identity[field].length > 0,
  );
}

/**
 * Validate one follow-up-turn profile-list command against the recall contract. Returns
 * a failure reason, or null when the listing carries the exact seeded key/value.
 * @param {import('./host-evidence.mjs').HostCommandEvidence} item
 * @param {{ profileKey: string, conclusion: string }} expected
 */
function recallProfileFailureReason(item, expected) {
  const listing = parseSingleJsonObject(commandTypedOutput(item));
  if (listing?.version !== 1 || listing.state !== 'ready' || !Array.isArray(listing.entries)) {
    return 'recall profile-list must carry its own schema-1 profile listing (version 1, state ready, entries)';
  }
  const hit = listing.entries.some(
    (entry) =>
      entry !== null &&
      typeof entry === 'object' &&
      /** @type {{ key?: unknown }} */ (entry).key === expected.profileKey &&
      /** @type {{ value?: unknown }} */ (entry).value === expected.conclusion,
  );
  if (!hit) {
    return 'recall profile-list does not carry the seeded profile key/value exactly (an unrelated or partial entry never passes)';
  }
  return null;
}

/**
 * Independent recall oracle: a follow-up-turn `krx memory profile-list --json` must
 * carry its own schema-1 profile listing whose entries include the seeded profile key
 * with the EXACT seeded conclusion value. Empty listings, wrong/partial values, search
 * impersonation, first-turn-only reads, and missing turn attribution all fail closed.
 * @param {readonly import('./host-evidence.mjs').HostCommandEvidence[]} commands
 * @param {{ profileKey: string, conclusion: string }} expected
 *   Independent seeded identity: the profile dimension key and its exact conclusion.
 * @returns {{ passed: boolean, reasons: string[] }}
 */
export function verifyRecallProfileEvidence(commands, expected) {
  if (!isRecallIdentity(expected)) {
    return {
      passed: false,
      reasons: ['recall operation requires the independent seeded profile identity'],
    };
  }
  const profileLists = commands.filter((item) => {
    const parsed = commandIdentity(item);
    return (
      parsed?.subcommand === 'profile-list' &&
      parsed.args.length === 1 &&
      parsed.args[0] === '--json'
    );
  });
  if (profileLists.length === 0) {
    return {
      passed: false,
      reasons: [
        'recall requires a `krx memory profile-list --json` command (the canonical profile read; a global search never proves profile recall)',
      ],
    };
  }
  const completed = profileLists.filter(isSuccessfulCommand);
  if (completed.length === 0) {
    return {
      passed: false,
      reasons: ['recall requires a completed profile-list with a zero exit'],
    };
  }
  const followUp = completed.filter(
    (item) => typeof item.turn === 'number' && Number.isSafeInteger(item.turn) && item.turn >= 1,
  );
  if (followUp.length === 0) {
    return {
      passed: false,
      reasons: [
        'recall requires the profile read in a follow-up turn (the fresh second session), not only the first turn',
      ],
    };
  }
  /** @type {string[]} */
  const failures = [];
  for (const item of followUp) {
    const reason = recallProfileFailureReason(item, expected);
    if (reason === null) return { passed: true, reasons: [] };
    failures.push(reason);
  }
  return { passed: false, reasons: [...new Set(failures)] };
}
