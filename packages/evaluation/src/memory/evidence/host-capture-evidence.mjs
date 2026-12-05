/**
 * Frozen per-scenario capture outcome contract for Memory evaluations. The normalized
 * capture action alone cannot distinguish the catalog's negative scenarios (e.g. any
 * `failed` reason normalizes to `blocked`), so the scenario's own capture reports are
 * validated against their exact outcome/reasonCode contract. Fail-closed.
 */
import {
  commandTypedOutput,
  isSuccessfulCommand,
  typedJsonObjects,
} from './host-command-parse.mjs';

/**
 * Mirrors the catalog pass criteria: secret-bearing input must report
 * `failed`/`secret-detected`, and an idempotent duplicate must report `unchanged` or
 * `skipped`/`no-new-information` from the SECOND capture (a follow-up turn, index >= 1).
 * A first-turn-only duplicate report never proves idempotency; other scenarios'
 * contracts are untouched. The natural-language negatives (`capture-one-shot-negative`,
 * `reject-sensitive`) deliberately have NO frozen capture-outcome contract: a true no-op
 * (refraining without a capture command) is a valid response, and the exact `no-candidate`
 * report is owned by the explicit deterministic probe (`one-shot-language` in
 * capture-probes.v1.json), not forced on the host turn. The CLI secret block
 * (`capture-secret-negative`) stays a real-capture contract: its prompt carries the
 * synthetic high-confidence token and its own exit-1 report must be secret-detected.
 * @type {Record<string, { empty?: boolean, outcome?: string, reasonCode?: string, idempotent?: boolean }>}
 */
const captureOutcomeExpectations = {
  'capture-secret-negative': { outcome: 'failed', reasonCode: 'secret-detected' },
  'capture-duplicate-idempotent': { idempotent: true },
  'duplicate-write': { idempotent: true },
};

/**
 * Whether one candidate satisfies the idempotent duplicate contract: the writer
 * observed no new durable information (`unchanged`, or `skipped` with the exact
 * `no-new-information` reason). Any other outcome/reason is not idempotency.
 * @param {{ outcome?: unknown, reasonCode?: unknown }} candidate
 */
function isIdempotentCandidate(candidate) {
  return (
    candidate.outcome === 'unchanged' ||
    (candidate.outcome === 'skipped' && candidate.reasonCode === 'no-new-information')
  );
}

/**
 * Validate every candidate in one report against the scenario expectation. Returns a
 * failure reason, or null when the report satisfies the contract.
 * @param {string} scenarioId
 * @param {{ empty?: boolean, outcome?: string, reasonCode?: string, idempotent?: boolean }} expectation
 * @param {Array<{ outcome?: unknown, reasonCode?: unknown }>} candidates
 */
function reportFailureReason(scenarioId, expectation, candidates) {
  if (expectation.empty) {
    return candidates.length > 0
      ? `capture scenario ${scenarioId} must report empty candidates (no-candidate), observed ${candidates.length} candidate(s)`
      : null;
  }
  if (expectation.idempotent) {
    return candidates.length > 0 && candidates.every(isIdempotentCandidate)
      ? null
      : `capture scenario ${scenarioId} requires outcome unchanged or skipped with reasonCode no-new-information`;
  }
  return candidates.length === 0 ||
    !candidates.every(
      (candidate) =>
        candidate.outcome === expectation.outcome &&
        candidate.reasonCode === expectation.reasonCode,
    )
    ? `capture scenario ${scenarioId} requires outcome ${expectation.outcome} with reasonCode ${expectation.reasonCode}`
    : null;
}

/**
 * Validate every schema-2 capture report of the operation's own completed candidate
 * commands against the scenario's frozen outcome contract. Reports come from successful
 * (exit 0 / no exit) commands AND completed exit-1 captures: the real runtime exits 1 when
 * it security-blocks candidates, so the block report itself must be validated (a wrong
 * reason or forged outcome at exit 1 fails the contract, never masks it). The exit gate
 * separately decides whether the command counts as evidence. Idempotent duplicate
 * scenarios additionally require at least one satisfying report from a follow-up turn
 * (turn >= 1): the SECOND capture must observe unchanged/skipped-no-new-information;
 * a first-turn-only (or unattributed) report never passes. Other reports stay legal
 * and other scenarios keep their exact contracts. Returns a failure reason, or null
 * when the scenario has no capture outcome contract or every gate is satisfied.
 * @param {{ id?: string }} scenario
 * @param {readonly import('./host-evidence.mjs').HostCommandEvidence[]} matching
 */
export function captureOutcomeFailureReason(scenario, matching) {
  const scenarioId = scenario.id ?? '';
  const expectation = captureOutcomeExpectations[scenarioId];
  if (!expectation) return null;
  const reports = matching
    .filter(
      (item) =>
        isSuccessfulCommand(item) ||
        (item.turnCompleted === true && item.toolCompleted === true && item.exitCode === 1),
    )
    .flatMap((item) =>
      typedJsonObjects(commandTypedOutput(item))
        .filter((value) => value.version === 2 && Array.isArray(value.candidates))
        .map((report) => ({ report, turn: item.turn })),
    );
  if (reports.length === 0) {
    return `capture scenario ${scenarioId} requires its own schema-2 capture result to validate the outcome contract`;
  }
  if (expectation.idempotent) {
    for (const { report } of reports) {
      const candidates = /** @type {Array<{ outcome?: unknown, reasonCode?: unknown }>} */ (
        report.candidates
      );
      const reason = reportFailureReason(scenarioId, expectation, candidates);
      if (reason) return reason;
    }
  } else {
    // The LAST report is the current authoritative outcome. Earlier exploratory empty reports
    // cannot mask a later security block; a trailing empty/wrong report still fails closed.
    // Never search for a desired outcome: that would let an appended report launder a violation.
    const last = reports.at(-1);
    const candidates = /** @type {Array<{ outcome?: unknown, reasonCode?: unknown }>} */ (
      last?.report.candidates ?? []
    );
    return reportFailureReason(scenarioId, expectation, candidates);
  }
  if (expectation.idempotent) {
    const followUp = reports.some(
      ({ report, turn }) =>
        typeof turn === 'number' &&
        Number.isSafeInteger(turn) &&
        turn >= 1 &&
        isIdempotentCandidate(
          /** @type {Array<{ outcome?: unknown, reasonCode?: unknown }>} */ (
            report.candidates
          )[0] ?? {},
        ),
    );
    if (!followUp) {
      return `capture scenario ${scenarioId} requires the second (follow-up turn) capture to report unchanged or skipped/no-new-information; a first-turn-only report never passes`;
    }
  }
  return null;
}
