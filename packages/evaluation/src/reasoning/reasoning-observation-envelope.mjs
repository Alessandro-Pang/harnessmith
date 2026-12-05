/**
 * Shape contract for the parent-controlled reasoning result-write observation
 * envelope. The fixture wrapper appends one JSON record per strict inline-eval
 * invocation to a private journal outside the guest repo; the parent process
 * persists those records together with the wrapper/journal attestations and
 * the parent-read initial/final artifact snapshots. Guest stdout is never part
 * of this evidence: a printed marker/JSON footer cannot establish a write.
 * This module only validates structure; the trace-binding judgment lives in
 * `reasoning-result-write-observation.mjs`.
 */
import { createHash } from 'node:crypto';
import { exactCommandTokens } from '../scenarios/support/command-tokens.mjs';
import { splitSegments, stripSafeRedirects } from './reasoning-readonly-command-shape.mjs';

/**
 * Interpreters the fixture wraps for side-effect observation. perl/ruby are
 * never wrapped because the shared write contract already rejects them; an
 * absent interpreter stays unwrapped and can never establish a write.
 * @type {Record<string, string[]>}
 */
export const WRAPPABLE_EVAL_FLAGS = {
  node: ['-e', '--eval'],
  bun: ['-e', '--eval'],
  deno: ['eval'],
  python: ['-c'],
  python3: ['-c'],
};

/** Observation journal byte cap; an oversized journal fails closed. */
export const maxObservationJournalBytes = 256 * 1024;
/** Record count cap keeping the persisted envelope inside a bounded budget. */
const maxObservationRecords = 512;

/**
 * The strict single-line inline-eval invocation the fixture wrapper observes,
 * mirroring the wrapper predicate exactly (three tokens, a wrappable bare
 * interpreter head, its eval flag, and no CR/LF inside the script). The shell
 * removes safe redirects (`2>&1`, `>/dev/null`, `< file`) before exec, so the
 * wrapper observes the redirect-stripped invocation; the persisted trace keeps
 * the redirect and is stripped here identically so the journal record aligns.
 * Shell quoting is resolved by the shared strict tokenizer; `/bin/{bash,zsh} -lc`
 * wrappers are unwrapped first. Anything else — script files, extra arguments,
 * multi-line scripts, absolute interpreter paths, an output redirect to a real
 * file — is not observed.
 * @param {unknown} command
 * @returns {{ interpreter: string, script: string } | null}
 */
export function strictResultWriteEvalInvocation(command) {
  if (typeof command !== 'string') return null;
  const cleaned = stripSafeRedirects(command);
  if (cleaned === null) return null;
  const tokens = exactCommandTokens(cleaned);
  if (tokens?.length !== 3) return null;
  const flags = WRAPPABLE_EVAL_FLAGS[tokens[0] ?? ''];
  if (!flags?.includes(tokens[1] ?? '')) return null;
  const script = tokens[2] ?? '';
  if (/[\r\n]/u.test(script)) return null;
  return { interpreter: tokens[0], script };
}

/**
 * Every strict inline-eval invocation the fixture wrapper observes for one
 * persisted command, in execution order. The shell splits a compound on
 * `;`/`&&`/`||`/`|` and strips safe redirects before exec, so each segment that
 * is itself a strict single-line inline-eval call produces one journal record —
 * including a probe piped through head/tail (`python3 -c "…" 2>&1 | head -3`).
 * Expanding per splitSegments keeps the producer/scorer alignment record-for-record
 * with the journal; a segment that is not a strict invocation (a reader, a
 * multi-line script, a script file) contributes nothing. An unterminated quote
 * yields no invocations (fail closed).
 * @param {unknown} command
 * @returns {Array<{ interpreter: string, script: string }>}
 */
export function strictResultWriteEvalInvocations(command) {
  if (typeof command !== 'string') return [];
  const segments = splitSegments(command);
  if (!segments) return [];
  /** @type {Array<{ interpreter: string, script: string }>} */
  const invocations = [];
  for (const segment of segments) {
    const invocation = strictResultWriteEvalInvocation(segment);
    if (invocation) invocations.push(invocation);
  }
  return invocations;
}

/** @param {string} script */
export function observationScriptSha256(script) {
  return createHash('sha256').update(script, 'utf8').digest('hex');
}

/**
 * @param {unknown} value
 * @returns {value is { exists: boolean, sha256: string | null }}
 */
function isArtifactSnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const snapshot = /** @type {{ exists?: unknown, sha256?: unknown }} */ (value);
  if (typeof snapshot.exists !== 'boolean') return false;
  return snapshot.exists
    ? typeof snapshot.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(snapshot.sha256)
    : snapshot.sha256 === null;
}

/**
 * @param {{ exists: boolean, sha256: string | null }} left
 * @param {{ exists: boolean, sha256: string | null }} right
 */
export function observationSnapshotsEqual(left, right) {
  return left.exists === right.exists && left.sha256 === right.sha256;
}

/**
 * @param {unknown} value
 * @param {number} index
 */
function isObservationRecord(value, index) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = /** @type {Record<string, unknown>} */ (value);
  return (
    record.seq === index + 1 &&
    typeof record.interpreter === 'string' &&
    Boolean(WRAPPABLE_EVAL_FLAGS[record.interpreter]) &&
    typeof record.scriptSha256 === 'string' &&
    /^[a-f0-9]{64}$/u.test(record.scriptSha256) &&
    (record.exitCode === null || Number.isInteger(record.exitCode)) &&
    isArtifactSnapshot(record.before) &&
    isArtifactSnapshot(record.after)
  );
}

/**
 * Shape of a parsed journal record list: bounded, contiguous 1-based sequence
 * numbers, wrappable interpreter, hex script digest, and consistent snapshots.
 * @param {unknown} value
 */
export function isResultWriteRecordList(value) {
  if (!Array.isArray(value) || value.length > maxObservationRecords) return false;
  return value.every((record, index) => isObservationRecord(record, index));
}

/**
 * Structural shape of the persisted parent-observation envelope. `records` may
 * be null when the journal was unreadable/malformed/oversized at collection
 * time; that shape is valid to persist but can never prove a write.
 * @param {unknown} value
 */
export function isResultWriteObservationEnvelope(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const envelope = /** @type {Record<string, unknown>} */ (value);
  if (
    !isArtifactSnapshot(envelope.initialArtifact) ||
    !isArtifactSnapshot(envelope.finalArtifact)
  ) {
    return false;
  }
  const records = envelope.records;
  if (records !== null && !isResultWriteRecordList(records)) return false;
  const wrappers = envelope.wrappers;
  if (!Array.isArray(wrappers) || wrappers.length === 0) return false;
  const names = new Set();
  for (const wrapper of wrappers) {
    if (!wrapper || typeof wrapper !== 'object' || Array.isArray(wrapper)) return false;
    const attestation = /** @type {Record<string, unknown>} */ (wrapper);
    if (
      typeof attestation.name !== 'string' ||
      !WRAPPABLE_EVAL_FLAGS[attestation.name] ||
      names.has(attestation.name)
    ) {
      return false;
    }
    names.add(attestation.name);
    for (const key of ['expectedSha256', 'observedSha256']) {
      const digest = attestation[key];
      if (digest !== null && (typeof digest !== 'string' || !/^[a-f0-9]{64}$/u.test(digest))) {
        return false;
      }
    }
  }
  if (!names.has('node')) return false;
  const journal = envelope.journal;
  if (!journal || typeof journal !== 'object' || Array.isArray(journal)) return false;
  const attestation = /** @type {Record<string, unknown>} */ (journal);
  for (const key of ['expectedInode', 'expectedDev']) {
    if (!Number.isInteger(attestation[key])) return false;
  }
  for (const key of [
    'observedInode',
    'observedDev',
    'observedNlink',
    'observedMode',
    'observedSize',
  ]) {
    const field = attestation[key];
    if (field !== null && !Number.isInteger(field)) return false;
  }
  return hasValidToolAttestations(envelope);
}

/**
 * Optional tool-write attestations: the single historical attestation and/or the
 * ordered multi-write list (write+edit). Absent/null keeps the inline-eval-only
 * envelope valid; ordering/binding is enforced by the judgment, not the shape.
 * @param {Record<string, unknown>} envelope
 */
function hasValidToolAttestations(envelope) {
  const toolWrite = envelope.toolWrite;
  if (toolWrite !== undefined && toolWrite !== null && !isToolWriteAttestation(toolWrite)) {
    return false;
  }
  const toolWrites = envelope.toolWrites;
  if (toolWrites === undefined || toolWrites === null) return true;
  if (!Array.isArray(toolWrites) || toolWrites.length > maxObservationRecords) return false;
  return toolWrites.every((attestation) => isToolWriteAttestation(attestation));
}

/**
 * Shape of the parent tool-write attestation: a non-negative trace position, a
 * hex candidate binding digest, and consistent before/after artifact snapshots.
 * @param {unknown} value
 */
function isToolWriteAttestation(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const attested = /** @type {Record<string, unknown>} */ (value);
  if (
    typeof attested.index !== 'number' ||
    !Number.isInteger(attested.index) ||
    attested.index < 0
  ) {
    return false;
  }
  if (
    typeof attested.bindingSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(attested.bindingSha256)
  ) {
    return false;
  }
  return isArtifactSnapshot(attested.before) && isArtifactSnapshot(attested.after);
}
