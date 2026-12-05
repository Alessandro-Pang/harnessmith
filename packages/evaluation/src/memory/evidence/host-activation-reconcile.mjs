/**
 * Durable-input activation reconciliation for Memory evaluations (proposal-first
 * contract). Automatic durable capture records a `proposed` input; the explicit
 * `memory activate` lifecycle step is the only proposed → active path, and its own
 * typed result is `updated` (status active). A scenario that expects this run to
 * CREATE a durable project input is therefore satisfied by the operation's OWN
 * capture(proposed, M) → activate(updated/active, M) sequence for ONE identical
 * memoryId, confirmed by the independent created/updated file-state transition.
 * A later idempotent re-run (`unchanged`) never erases that creation proof.
 * Shared by the producer execution and the independent scorer so both normalize
 * identically from the same bytes.
 *
 * Trust boundary: an activate-only ledger, a proposed-only run, a different or
 * malformed id, a non-active status, an unrelated writer, or an absent independent
 * transition never manufactures a created claim — the original observation is kept
 * and fails closed downstream. Activation of a pre-existing (seeded) proposal has
 * no this-run capture creation proof and stays an update, never a created rescue.
 */
import {
  commandIdentity,
  commandTypedOutput,
  isSuccessfulCommand,
  typedActionFromPayload,
  typedJsonObjects,
} from './host-command-parse.mjs';
import { commandBindsFixture } from './host-fixture-binding.mjs';

const memoryIdPattern = /^mem_[a-f0-9]{32}$/u;
/** Catalog operations whose durable creation is the fixed capture path + activation.
 *  Durable inputs and durable finding/experience retention are all proposal-first: the
 *  capture records a sourced proposal and the explicit activate commits the same record. */
const durableInputCreateOperations = new Set([
  'capture',
  'capture-input',
  'capture-finding',
  'capture-experience',
]);

/**
 * One proposed durable-input observation from the real schema-2 capture path:
 * the payload must pass the shared fail-closed outcome normalization and its first
 * candidate must be a recorded proposal carrying a well-formed memoryId.
 * @param {Record<string, unknown>} value
 * @returns {string | null}
 */
function proposedInputId(value) {
  if (value.version !== 2 || !Array.isArray(value.candidates)) return null;
  if (typedActionFromPayload(value) === null) return null;
  const first = value.candidates[0];
  if (first === null || typeof first !== 'object') return null;
  const candidate = /** @type {{ outcome?: unknown, reasonCode?: unknown, memoryId?: unknown }} */ (
    first
  );
  if (candidate.outcome !== 'proposed' || candidate.reasonCode !== 'typed-proposal-recorded') {
    return null;
  }
  if (typeof candidate.memoryId !== 'string' || !memoryIdPattern.test(candidate.memoryId)) {
    return null;
  }
  return candidate.memoryId;
}

/**
 * One explicit activation observation: the real lifecycle result commits the SAME
 * captured record to `active` (typed action updated, schema-2 versioned result).
 * @param {Record<string, unknown>} value
 * @returns {string | null}
 */
function activatedInputId(value) {
  if (value.version !== 2 || value.action !== 'updated' || value.status !== 'active') return null;
  if (typeof value.memoryId !== 'string' || !memoryIdPattern.test(value.memoryId)) return null;
  return value.memoryId;
}

/**
 * Rescue this run's durable-input creation from the operation's OWN capture →
 * activate sequence. Only a write/created durable-input scenario with an
 * independent created/updated transition qualifies; the creation proof is a
 * recorded proposal followed by an explicit activation of the IDENTICAL memoryId.
 * Returns the created observation (keeping the activation's real reasonCode), or
 * undefined when no complete proof exists — never a blanket created pass.
 * @param {{ expectedDecision: string, expectedAction?: string, operation?: string }} scenario
 * @param {readonly import('./host-evidence.mjs').HostCommandEvidence[]} commands
 * @param {string} transition independent file-state transition (created/updated/no-change)
 * @param {{ repo: string, repoRealpath?: string, scope?: string }} [fixture]
 * @returns {{ action: string, reasonCode: string } | undefined}
 */
export function reconcileDurableInputActivation(scenario, commands, transition, fixture) {
  if (scenario.expectedDecision !== 'write' || scenario.expectedAction !== 'created')
    return undefined;
  if (!durableInputCreateOperations.has(scenario.operation ?? '')) return undefined;
  if (transition !== 'created' && transition !== 'updated') return undefined;
  // Ordered stream of the operation's OWN successful capture/activate typed results;
  // an activation only proves creation when THIS run proposed the same record first.
  const proposedIds = new Set();
  let rescued;
  for (const item of commands.filter(isSuccessfulCommand)) {
    const parsed = commandIdentity(item);
    if (parsed === null) continue;
    if (parsed.subcommand !== 'capture' && parsed.subcommand !== 'activate') continue;
    if (!commandBindsFixture(item, parsed, fixture)) continue;
    for (const value of typedJsonObjects(commandTypedOutput(item))) {
      if (parsed.subcommand === 'capture') {
        const id = proposedInputId(value);
        if (id !== null) proposedIds.add(id);
        continue;
      }
      const id = activatedInputId(value);
      if (id !== null && proposedIds.has(id)) rescued = value;
    }
  }
  if (rescued === undefined) return undefined;
  const reasonCode = rescued.reasonCode;
  return {
    action: 'created',
    reasonCode: typeof reasonCode === 'string' && reasonCode ? reasonCode : 'typed-output-missing',
  };
}
