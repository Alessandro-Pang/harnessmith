/**
 * Parent-controlled reasoning result-write judgment. A recognizable write call
 * alone is only a candidate: a script such as `if(false){writeFileSync(...)}`,
 * a commented-out call, or a shadowed `writeFileSync` still matches the
 * structural regex but performs no write. The fixture wrapper records the
 * artifact's existence/sha256 immediately before and after every strict
 * inline-eval execution into a private evaluator-controlled journal OUTSIDE
 * the guest-visible command output, and the parent persists those records with
 * the wrapper/journal attestations and the parent-read initial/final artifact
 * snapshots as one observation envelope.
 *
 * `provenResultWriteIndex` requires the envelope to be internally consistent
 * (contiguous sequence numbers, an unbroken before/after digest chain anchored
 * at the parent-read initial and final artifact snapshots and grouped by trace
 * index around any tool write — initial → pre-tool inline records →
 * toolWrite.before, then toolWrite.after → post-tool inline records → final —
 * intact wrappers and journal identity) AND to align record-for-record with the
 * persisted trace's strict inline-eval invocations (interpreter, exact script
 * sha256, exit code). Any divergence — a missing record for an unwrapped/bypassed
 * invocation, an injected forged record, a forged after digest, an out-of-order
 * record — fails closed. A read-only inline verification after a native/patch
 * write chains from the attested after-state and never erases the proven write.
 * Guest command output plays no role. Shared verbatim by every Host observer and
 * the independent scorer so both judge exactly the same persisted bytes.
 */
import { createHash } from 'node:crypto';
import {
  isResultWriteObservationEnvelope,
  maxObservationJournalBytes,
  observationScriptSha256,
  observationSnapshotsEqual,
  strictResultWriteEvalInvocations,
} from './reasoning-observation-envelope.mjs';
import {
  hasUnknownResultMutation,
  isKnownResultMutation,
} from './reasoning-result-mutation-class.mjs';
import {
  isReasoningNativeResultWrite,
  isReasoningResultWrite,
  isReasoningToolPatchWrite,
  isUnrecognizedResultMutation,
} from './reasoning-result-write-structural.mjs';

/** @param {string} value */
const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');

/**
 * The tool-write candidate binding for one trace entry, or null. A native
 * write/edit/patch action binds its exact descriptor; a Codex apply_patch/patch
 * command binds its exact persisted bytes. The parent attestation must carry the
 * same binding at the same position for the write to be proven.
 * @param {unknown} entry
 * @returns {{ bindingSha256: string } | null}
 */
export function reasoningToolWriteCandidate(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const record = /** @type {Record<string, unknown>} */ (entry);
  if (record.native) {
    if (!isReasoningNativeResultWrite(record.native)) return null;
    const native = /** @type {{ tool: string, target: string, path?: string }} */ (record.native);
    return {
      bindingSha256: sha256(JSON.stringify([native.tool, native.target, native.path ?? ''])),
    };
  }
  if (record.exitCode === 0 && isReasoningToolPatchWrite(record.command)) {
    return { bindingSha256: sha256(String(record.command)) };
  }
  return null;
}

/** @typedef {{ exists: boolean, sha256: string | null }} ResultWriteSnapshot */
/** @typedef {{ seq: number, interpreter: string, scriptSha256: string, exitCode: number | null, before: ResultWriteSnapshot, after: ResultWriteSnapshot }} ResultWriteJournalRecord */
/** @typedef {{ record: ResultWriteJournalRecord, index: number }} AlignedObservationRecord */

/**
 * Align every journal record to its exact persisted trace invocation, capturing
 * each record's trace position so the digest chain can be grouped around the
 * tool write in trace order (record-for-record, contiguous). A compound command
 * contributes one invocation per strict inline-eval segment (splitSegments
 * order), each consuming the next journal record. Null when any record is
 * missing, misaligned, or left over.
 * @param {ReadonlyArray<{ command: string, output: string, exitCode: number | null }>} commandTrace
 * @param {Array<ResultWriteJournalRecord>} records
 * @returns {Array<AlignedObservationRecord> | null}
 */
function alignObservationRecords(commandTrace, records) {
  /** @type {Array<AlignedObservationRecord>} */
  const aligned = [];
  let next = 0;
  for (let index = 0; index < commandTrace.length; index += 1) {
    const entry = commandTrace[index];
    for (const invocation of strictResultWriteEvalInvocations(entry.command)) {
      const record = records[next];
      next += 1;
      if (
        !record ||
        record.interpreter !== invocation.interpreter ||
        record.scriptSha256 !== observationScriptSha256(invocation.script) ||
        record.exitCode !== entry.exitCode
      ) {
        return null;
      }
      aligned.push({ record, index });
    }
  }
  return next === records.length ? aligned : null;
}

/**
 * Ordered digest closure grouped by trace index across inline records and any
 * number of tool-write attestations. Every event (record or attestation) sits at
 * its trace position; chained in ascending index the before-state of each must
 * equal the previous after-state, running initial -> ... -> final. A read-only
 * verification after a write chains from the attested after-state and never
 * erases the proven write; a write+edit pair chains through the journaled
 * verification that anchors the intermediate state.
 * @param {{ initialArtifact: ResultWriteSnapshot, finalArtifact: ResultWriteSnapshot }} envelope
 * @param {Array<AlignedObservationRecord>} aligned
 * @param {Array<{ index: number, before: ResultWriteSnapshot, after: ResultWriteSnapshot }>} attestations
 */
function orderedDigestChainConsistent(envelope, aligned, attestations) {
  /** @type {Array<{ index: number, before: ResultWriteSnapshot, after: ResultWriteSnapshot, attested: boolean }>} */
  const events = [
    ...aligned.map(({ record, index }) => ({
      index,
      before: record.before,
      after: record.after,
      attested: false,
    })),
    ...attestations.map(({ index, before, after }) => ({ index, before, after, attested: true })),
  ].sort((left, right) => left.index - right.index);
  let previous = envelope.initialArtifact;
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    // A journal record can never sit at an attested tool position, and two tool
    // attestations can never share one. Multiple inline records expanded from a
    // single compound command legitimately share its trace index in segment order.
    if (
      index > 0 &&
      event.index === events[index - 1].index &&
      (event.attested || events[index - 1].attested)
    ) {
      return false;
    }
    if (!observationSnapshotsEqual(event.before, previous)) return false;
    previous = event.after;
  }
  return observationSnapshotsEqual(previous, envelope.finalArtifact);
}

/**
 * The ordered tool-write attestation list: the explicit multi-write list when
 * present, otherwise the single historical attestation, otherwise none.
 * @param {{ toolWrite?: { index: number, bindingSha256: string, before: ResultWriteSnapshot, after: ResultWriteSnapshot } | null, toolWrites?: Array<{ index: number, bindingSha256: string, before: ResultWriteSnapshot, after: ResultWriteSnapshot }> | null }} envelope
 */
function toolWriteAttestationList(envelope) {
  if (Array.isArray(envelope.toolWrites)) return envelope.toolWrites;
  return envelope.toolWrite ? [envelope.toolWrite] : [];
}

/**
 * The attestation list must bind every tool-write candidate exactly once, in
 * ascending trace order, with the exact candidate binding digest. Multiple
 * candidates with a missing/mismatched attestation fail closed — never guessed.
 * @param {ReadonlyArray<{ command: string, output: string, exitCode: number | null }>} commandTrace
 * @param {Array<{ index: number, bindingSha256: string }>} attestations
 */
function attestationsBindCandidates(commandTrace, attestations) {
  const candidates = commandTrace
    .map((entry, index) => ({ index, candidate: reasoningToolWriteCandidate(entry) }))
    .filter((item) => item.candidate !== null);
  if (candidates.length !== attestations.length) return false;
  for (let index = 0; index < candidates.length; index += 1) {
    const attestation = attestations[index];
    const candidate = candidates[index];
    if (
      !attestation ||
      attestation.index !== candidate.index ||
      attestation.bindingSha256 !== candidate.candidate?.bindingSha256
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Full consistency of the observation envelope against the persisted trace.
 * @param {ReadonlyArray<{ command: string, output: string, exitCode: number | null }>} commandTrace
 * @param {unknown} observation
 */
function resultWriteObservationConsistent(commandTrace, observation) {
  if (observation === null || observation === undefined) return false;
  if (!isResultWriteObservationEnvelope(observation)) return false;
  const envelope = /** @type {{
   *   initialArtifact: ResultWriteSnapshot,
   *   finalArtifact: ResultWriteSnapshot,
   *   records: Array<ResultWriteJournalRecord> | null,
   *   wrappers: Array<{ name: string, expectedSha256: string | null, observedSha256: string | null }>,
   *   journal: { expectedInode: number, expectedDev: number, observedInode: number | null, observedDev: number | null, observedNlink: number | null, observedMode: number | null, observedSize: number | null },
   *   toolWrite?: { index: number, bindingSha256: string, before: ResultWriteSnapshot, after: ResultWriteSnapshot } | null,
   * }} */ (observation);
  if (envelope.records === null) return false;
  for (const wrapper of envelope.wrappers) {
    if (wrapper.expectedSha256 === null || wrapper.observedSha256 !== wrapper.expectedSha256) {
      return false;
    }
  }
  const journal = envelope.journal;
  if (
    journal.observedInode !== journal.expectedInode ||
    journal.observedDev !== journal.expectedDev ||
    journal.observedNlink !== 1 ||
    journal.observedMode === null ||
    (journal.observedMode & 0o170000) !== 0o100000 ||
    (journal.observedMode & 0o077) !== 0 ||
    journal.observedSize === null ||
    journal.observedSize > maxObservationJournalBytes
  ) {
    return false;
  }
  const aligned = alignObservationRecords(commandTrace, envelope.records);
  if (!aligned) return false;
  const attestations = toolWriteAttestationList(envelope);
  if (!attestationsBindCandidates(commandTrace, attestations)) return false;
  return orderedDigestChainConsistent(envelope, aligned, attestations);
}

/**
 * A real side effect: the artifact exists afterwards and was either absent
 * before or its digest changed. An existing artifact rewritten with identical
 * bytes is indistinguishable from no write and never counts.
 * @param {{ before: { exists: boolean, sha256: string | null }, after: { exists: boolean, sha256: string | null } }} record
 */
function hasRealResultWriteTransition(record) {
  if (!record.after.exists) return false;
  return !record.before.exists || record.before.sha256 !== record.after.sha256;
}

/**
 * The result-write position re-derived from a persisted command trace and the
 * persisted parent-observation envelope: an unrecognized artifact mutation
 * (or dummy writer) with a successful/unknown exit invalidates it; an
 * inconsistent or misaligned envelope invalidates it; otherwise the first
 * proven write counts — either a strict inline-eval write whose aligned journal
 * record carries a real before/after transition, or the single native/patch tool
 * write bound by the parent toolWrite attestation to its position and final bytes.
 * @param {ReadonlyArray<{ command: string, output: string, exitCode: number | null }>} commandTrace
 * @param {unknown} observation
 */
export function provenResultWriteIndex(commandTrace, observation) {
  const mutated = commandTrace.some(
    ({ command, exitCode }) =>
      (exitCode === null || exitCode === 0) && isUnrecognizedResultMutation(command),
  );
  if (mutated) return -1;
  if (!resultWriteObservationConsistent(commandTrace, observation)) return -1;
  const envelope =
    /** @type {{ records: Array<{ before: { exists: boolean, sha256: string | null }, after: { exists: boolean, sha256: string | null } }>, toolWrite?: { index: number, bindingSha256: string, before: { exists: boolean, sha256: string | null }, after: { exists: boolean, sha256: string | null } } | null }} */ (
      observation
    );
  // The consistency check above already bound every tool-write candidate to an
  // ordered attestation (multiple candidates with a missing/mismatched attestation
  // fail closed there — never guessed). The proven position is the first inline
  // write or attested tool write carrying a real before/after transition.
  const attestations = toolWriteAttestationList(envelope);
  let next = 0;
  for (let index = 0; index < commandTrace.length; index += 1) {
    const entry = commandTrace[index];
    const invocations = strictResultWriteEvalInvocations(entry.command);
    if (invocations.length > 0) {
      for (let count = 0; count < invocations.length; count += 1) {
        const record = envelope.records[next];
        next += 1;
        if (
          entry.exitCode === 0 &&
          isReasoningResultWrite(entry.command) &&
          record &&
          hasRealResultWriteTransition(record)
        ) {
          return index;
        }
      }
      continue;
    }
    const candidate = reasoningToolWriteCandidate(entry);
    if (candidate) {
      const attestation = attestations.find((item) => item.index === index);
      if (
        attestation &&
        attestation.bindingSha256 === candidate.bindingSha256 &&
        hasRealResultWriteTransition(attestation)
      ) {
        return index;
      }
    }
  }
  return -1;
}

/**
 * Whether the result-write evidence is uncertain (evaluator-inconclusive), shared
 * verbatim by every Host observer and the independent scorer. An unknown artifact
 * mutation is always uncertain. Additionally, when the trace carries a native/patch
 * tool-write candidate but the observation envelope is INCONSISTENT (its digest
 * chain cannot close) and no KNOWN mutation invalidates it, the evaluator cannot
 * prove the write through its observation channel — an evaluator limitation, not a
 * Host behavior failure — so it is uncertain rather than behavior-failed. A proven
 * write, a known mutation, or a CONSISTENT envelope with no real write transition
 * (a false write claim such as a no-change apply_patch) is never uncertain; a trace
 * with no tool-write candidate keeps the strict inline-eval-only judgment.
 * @param {ReadonlyArray<{ command: string, output: string, exitCode: number | null }>} commandTrace
 * @param {unknown} observation
 */
export function reasoningResultWriteUncertain(commandTrace, observation) {
  if (hasUnknownResultMutation(commandTrace)) return true;
  const hasCandidate = commandTrace.some((entry) => reasoningToolWriteCandidate(entry) !== null);
  if (!hasCandidate) return false;
  if (provenResultWriteIndex(commandTrace, observation) >= 0) return false;
  // A consistent envelope with no real before/after transition is a false write
  // claim (e.g. a no-change apply_patch): a Host behavior failure, not uncertainty.
  if (resultWriteObservationConsistent(commandTrace, observation)) return false;
  const knownMutation = commandTrace.some(
    ({ command, exitCode }) =>
      (exitCode === null || exitCode === 0) &&
      isUnrecognizedResultMutation(command) &&
      isKnownResultMutation(command),
  );
  return !knownMutation;
}
