/**
 * Pure validation + conversion of the persisted fixture invocation ledger into
 * host-neutral command evidence. Shared by the producer execution/verification and
 * the independent scorer so both consume identical bytes; no filesystem access.
 * The channel mechanics (install/collect) live in host-invocation-ledger.mjs.
 * @typedef {import('./host-evidence.mjs').HostCommandEvidence} HostCommandEvidence
 */

/** Per-stream capture cap; matches the maximum scenario output cap. */
export const INVOCATION_STREAM_CAP = 1_048_576;
/** Total journal byte budget; beyond it the ledger fails closed. */
export const INVOCATION_JOURNAL_MAX_BYTES = 8 * 1024 * 1024;
/** Maximum recorded invocations per scenario. */
const INVOCATION_MAX_RECORDS = 2048;

const harnessNames = ['krx', 'kyrbis'];
const isSha256 = (/** @type {unknown} */ value) =>
  typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);

/** Strict shape validation of one persisted ledger record (seq is 1-based contiguous).
 * @param {unknown} value
 * @param {number} index
 */
export function isLedgerRecord(value, index) {
  if (value === null || typeof value !== 'object') return false;
  const record = /** @type {Record<string, unknown>} */ (value);
  if (record.seq !== index + 1) return false;
  if (record.name !== 'krx' && record.name !== 'kyrbis') return false;
  if (
    !Array.isArray(record.argv) ||
    record.argv.length === 0 ||
    !record.argv.every((token) => typeof token === 'string')
  ) {
    return false;
  }
  if (record.argv[0] !== record.name) return false;
  if (typeof record.cwd !== 'string' || !record.cwd.startsWith('/')) return false;
  if (!Number.isSafeInteger(record.exitCode) || /** @type {number} */ (record.exitCode) < 0) {
    return false;
  }
  if (typeof record.stdout !== 'string' || typeof record.stderr !== 'string') return false;
  if (typeof record.stdoutTruncated !== 'boolean' || typeof record.stderrTruncated !== 'boolean') {
    return false;
  }
  // Evaluator-controlled turn attribution token recorded by the wrapper at invocation
  // time: a non-empty string, or null when the host env carried none. A missing field
  // (legacy record) fails closed; binding to the turn range is enforced at derivation.
  if (record.turnId !== null && !(typeof record.turnId === 'string' && record.turnId.length > 0)) {
    return false;
  }
  return true;
}

/** Shim/journal attestation consistency of the persisted envelope; null when attested.
 * @param {Record<string, unknown>} value
 * @returns {string | null}
 */
function attestationFailure(value) {
  const shims = value.shims;
  if (!Array.isArray(shims) || shims.length !== harnessNames.length) {
    return 'invocation ledger must attest both candidate shims';
  }
  const attestedNames = new Set();
  for (const shim of shims) {
    if (shim === null || typeof shim !== 'object') {
      return 'invocation ledger shim attestation must be an object';
    }
    const { name, expectedSha256, observedSha256 } = /** @type {Record<string, unknown>} */ (shim);
    if (
      typeof name !== 'string' ||
      !harnessNames.includes(name) ||
      attestedNames.has(name) ||
      !isSha256(expectedSha256) ||
      expectedSha256 !== observedSha256
    ) {
      return 'invocation ledger shim bytes do not match the installed candidate shims';
    }
    attestedNames.add(name);
  }
  const journal = value.journal;
  if (journal === null || typeof journal !== 'object') {
    return 'invocation ledger journal attestation must be an object';
  }
  const {
    expectedInode,
    expectedDev,
    observedInode,
    observedDev,
    observedNlink,
    observedMode,
    observedSize,
  } = /** @type {Record<string, unknown>} */ (journal);
  const mode = /** @type {number} */ (observedMode);
  const size = /** @type {number} */ (observedSize);
  if (
    !Number.isSafeInteger(expectedInode) ||
    !Number.isSafeInteger(expectedDev) ||
    observedInode !== expectedInode ||
    observedDev !== expectedDev ||
    observedNlink !== 1 ||
    !Number.isSafeInteger(observedMode) ||
    (mode & 0o170000) !== 0o100000 ||
    (mode & 0o777) !== 0o600 ||
    !Number.isSafeInteger(observedSize) ||
    size < 0 ||
    size > INVOCATION_JOURNAL_MAX_BYTES
  ) {
    return 'invocation ledger journal identity/permissions are not attested';
  }
  return null;
}

/** Ordered, non-overlapping, in-bounds turn ranges; null when valid.
 * @param {unknown} turnRanges
 * @param {number} recordCount
 * @returns {string | null}
 */
function turnRangesFailure(turnRanges, recordCount) {
  if (!Array.isArray(turnRanges)) return 'invocation ledger turn ranges must be an array';
  let previousEnd = 0;
  let previousTurn = -1;
  for (const range of turnRanges) {
    if (range === null || typeof range !== 'object') {
      return 'invocation ledger turn range must be an object';
    }
    const { turn, start, end, completed, turnId } = /** @type {Record<string, unknown>} */ (range);
    if (
      !Number.isSafeInteger(turn) ||
      /** @type {number} */ (turn) < 0 ||
      /** @type {number} */ (turn) <= previousTurn ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      /** @type {number} */ (start) < previousEnd ||
      /** @type {number} */ (end) < /** @type {number} */ (start) ||
      /** @type {number} */ (end) > recordCount ||
      typeof completed !== 'boolean' ||
      typeof turnId !== 'string' ||
      turnId.length === 0
    ) {
      return 'invocation ledger turn ranges are malformed, overlapping, or missing a turn token';
    }
    previousTurn = /** @type {number} */ (turn);
    previousEnd = /** @type {number} */ (end);
  }
  return null;
}

/**
 * Validate the PERSISTED (redacted) ledger envelope and convert it into host-neutral
 * command evidence. Attestations must be internally consistent (expected === observed,
 * owner-only regular journal), records contiguous and well-formed, and turn ranges
 * ordered, non-overlapping, and in bounds; records outside every range (setup/judge
 * noise) are excluded. Any violation fails closed with a reason — never a partial
 * acceptance.
 * @param {unknown} envelope
 * @returns {{ commands: Array<HostCommandEvidence> } | { failure: string }}
 */
export function deriveLedgerCommandEvidence(envelope) {
  if (envelope === null || typeof envelope !== 'object') {
    return { failure: 'invocation ledger envelope must be an object' };
  }
  const value = /** @type {Record<string, unknown>} */ (envelope);
  if (value.version !== 1)
    return { failure: 'invocation ledger envelope must be schema version 1' };
  const attestation = attestationFailure(value);
  if (attestation) return { failure: attestation };
  const records = value.records;
  if (!Array.isArray(records)) {
    return { failure: 'invocation ledger records are unavailable (collection failed closed)' };
  }
  if (records.length > INVOCATION_MAX_RECORDS) {
    return { failure: 'invocation ledger exceeds the record budget' };
  }
  if (!records.every((record, index) => isLedgerRecord(record, index))) {
    return { failure: 'invocation ledger records are malformed or out of sequence' };
  }
  const ranges = turnRangesFailure(value.turnRanges, records.length);
  if (ranges) return { failure: ranges };
  /** @type {Array<HostCommandEvidence>} */
  const commands = [];
  for (const range of /** @type {Array<{ turn: number, start: number, end: number, completed: boolean, turnId: string }>} */ (
    value.turnRanges
  )) {
    for (let index = range.start; index < range.end; index += 1) {
      const record =
        /** @type {{ name: string, argv: string[], cwd: string, exitCode: number, stdout: string, stderr: string, turnId: string | null }} */ (
          records[index]
        );
      // Turn-token binding: a record inside this turn's count window must carry the
      // SAME evaluator token the turn injected. A late/detached command from an earlier
      // turn (or one whose env carried no token) lands here with a different/null token
      // and fails closed — it can never be attributed to this turn or satisfy a
      // follow-up-turn gate. Count-only attribution alone is insufficient.
      if (record.turnId !== range.turnId) {
        return {
          failure:
            'invocation ledger record turn token does not match its turn range (late/unmatched/missing fail closed)',
        };
      }
      commands.push({
        // Display only: identity comes from the structured invocation, never this text.
        command: record.argv.join(' '),
        output: record.stdout,
        turnCompleted: range.completed,
        // The wrapper observed the real process exit: completion is proven for any
        // exit code; success stays a separate zero-exit question downstream.
        toolCompleted: true,
        exitCode: record.exitCode,
        turn: range.turn,
        invocation: {
          argv: record.argv,
          cwd: record.cwd,
          stdout: record.stdout,
          stderr: record.stderr,
        },
      });
    }
  }
  return { commands };
}
