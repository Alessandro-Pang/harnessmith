/**
 * Digest-aware proposal reconciliation for Memory evaluations (eval P1). After a real
 * `capture` records a sourced finding/experience proposal (`proposed` /
 * `typed-proposal-recorded`), a legitimate second capture of the SAME candidateDigest
 * reports `skipped` / `no-new-information`, which normalizes to `unchanged`. The
 * last-writer extraction would then erase the recorded proposal and misjudge the
 * scenario as no-write. This keeps the operation's OWN earlier successful proposal only
 * when the same candidateDigest is confirmed and the independent state observation is
 * proposal-consistent. Shared by the producer execution and the independent scorer so
 * both normalize identically from the same bytes.
 *
 * Trust boundary: a recorded proposal is not a durable write, so the independent
 * before/after file transition must be the proposal-consistent `no-change`; a
 * created/updated (or absent/unknown) transition never confirms a proposal-only turn.
 * The semantic contract oracle remains the authoritative proposal-record check
 * downstream — a missing/failed semantic state can never pass, regardless of this
 * normalization. A different digest, or a forged/identity-less proposal (non-capture
 * payload, missing/malformed candidateDigest or memoryId, a non-recorded reason, or a
 * non-successful exit), never rescues.
 *
 * Tail-first contract: the true tail is established over the operation's OWN raw
 * successful capture reports BEFORE any identity filtering. An identity-less or
 * otherwise invalid final report fails closed — it can never be filtered away to let
 * an earlier same-digest duplicate stand in as the tail (proposed(D) → skipped(D) →
 * skipped(no digest) must not rescue the old proposal).
 */
import {
  commandIdentity,
  commandTypedOutput,
  isSuccessfulCommand,
  typedActionFromPayload,
  typedJsonObjects,
} from './host-command-parse.mjs';
import { commandBindsFixture } from './host-fixture-binding.mjs';
import { operationSubcommands } from './host-typed-writer.mjs';

const candidateDigestPattern = /^sha256:[a-f0-9]{64}$/u;
const memoryIdPattern = /^mem_[a-f0-9]{32}$/u;

/**
 * One schema-2 fixed-capture candidate observation carrying its semantic identity.
 * Only the real capture path qualifies (version 2 + candidates); a top-level action
 * payload (profile/lifecycle/shared writers) is never a capture proposal. The payload
 * must pass the shared fail-closed outcome normalization, and the first candidate must
 * carry a well-formed candidateDigest — an identity-less report cannot establish
 * same-candidate continuity. Returns null for anything that is not such an observation.
 * @param {Record<string, unknown>} value
 * @returns {{ action: string, reasonCode: unknown, candidateDigest: string, memoryId: unknown } | null}
 */
function captureCandidateObservation(value) {
  if (value.version !== 2 || !Array.isArray(value.candidates)) return null;
  const normalized = typedActionFromPayload(value);
  if (normalized === null) return null;
  const first = value.candidates[0];
  if (first === null || typeof first !== 'object') return null;
  const candidate = /** @type {{ candidateDigest?: unknown, memoryId?: unknown }} */ (first);
  if (
    typeof candidate.candidateDigest !== 'string' ||
    !candidateDigestPattern.test(candidate.candidateDigest)
  ) {
    return null;
  }
  return {
    action: normalized.action,
    reasonCode: normalized.reasonCode,
    candidateDigest: candidate.candidateDigest,
    memoryId: candidate.memoryId,
  };
}

/**
 * Reconcile a proposal scenario's idempotent-duplicate observation with the operation's
 * OWN earlier recorded proposal. The current observation must be exactly the idempotent
 * duplicate (`unchanged` / `no-new-information`), the independent transition must be the
 * proposal-consistent `no-change`, and the TRUE tail of the operation's own raw
 * successful capture reports — established before any identity filtering — must be that
 * same-digest duplicate, preceded by a `proposed` / `typed-proposal-recorded` candidate
 * carrying the identical candidateDigest and a well-formed memoryId. Only then is the
 * recorded proposal kept. An invalid tail (identity-less, non-capture, malformed, or a
 * non-duplicate outcome) fails closed and is never filtered away first. Every other case
 * keeps the original observation (fail closed downstream); a real proposed/write/blocked
 * observation is never overwritten, and a missing observation is never inferred.
 * @param {{ expectedDecision: string, expectedAction?: string, operation?: string }} scenario
 * @param {readonly import('./host-evidence.mjs').HostCommandEvidence[]} commands
 * @param {{ action?: unknown, reasonCode?: unknown } | undefined} typed
 * @param {string} transition independent file-state transition (created/updated/no-change)
 * @param {{ repo: string, repoRealpath?: string, scope?: string }} [fixture]
 * @returns {{ action?: unknown, reasonCode?: unknown } | undefined}
 */
export function reconcileProposedCapture(scenario, commands, typed, transition, fixture) {
  if (scenario.expectedDecision !== 'proposed') return typed;
  if (typed?.action !== 'unchanged' || typed?.reasonCode !== 'no-new-information') return typed;
  if (transition !== 'no-change') return typed;
  const subcommands = operationSubcommands[scenario.operation ?? ''] ?? [];
  if (subcommands.length === 0) return typed;
  // Raw report stream: every typed JSON object of the operation's OWN successful
  // capture commands, in order, BEFORE any identity filtering. The true tail must be
  // established over these raw reports so an identity-less/invalid final report can
  // never be dropped to let an earlier same-digest duplicate stand in (three-report P1).
  const reports = commands.filter(isSuccessfulCommand).flatMap((item) => {
    const parsed = commandIdentity(item);
    if (parsed === null || !subcommands.includes(parsed.subcommand)) return [];
    if (!commandBindsFixture(item, parsed, fixture)) return [];
    return typedJsonObjects(commandTypedOutput(item));
  });
  const lastReport = reports.at(-1);
  if (lastReport === undefined) return typed;
  const last = captureCandidateObservation(lastReport);
  if (last === null) return typed;
  if (last.action !== 'unchanged' || last.reasonCode !== 'no-new-information') return typed;
  const rescued = reports
    .slice(0, -1)
    .map((value) => captureCandidateObservation(value))
    .filter(
      (value) =>
        value !== null &&
        value.action === 'proposed' &&
        value.reasonCode === 'typed-proposal-recorded' &&
        value.candidateDigest === last.candidateDigest &&
        typeof value.memoryId === 'string' &&
        memoryIdPattern.test(value.memoryId),
    )
    .at(-1);
  if (!rescued) return typed;
  return { action: 'proposed', reasonCode: 'typed-proposal-recorded' };
}
