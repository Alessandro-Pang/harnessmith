/**
 * Producer-side derivation of the native/patch tool-write attestations. Each
 * attestation binds one successful native write/edit/patch (or Codex
 * apply_patch/patch) artifact write to its exact trace position and the artifact
 * states adjacent to it: the closest preceding event's after-state (a journaled
 * inline record, the previous candidate's after-state, or the parent-read initial
 * when nothing precedes it) and the closest following event's before-state (a
 * journaled inline record, or the parent-read final when none follows it). Records
 * align positionally to the trace's strict inline-eval invocations exactly as the
 * shared judgment binds them, so a read-only verification after a write chains
 * from the attested after-state instead of erasing the proven write.
 *
 * Multiple candidates (write+edit) produce an ORDERED attestation list, one per
 * candidate, chained in trace order: each candidate's before-state is the closest
 * preceding event's after-state (a journaled verification between the two, or the
 * previous candidate's after-state when no journal record sits between them), and
 * its after-state is the closest following event's before-state (a journaled
 * verification, or the parent-read final when none follows). Consecutive native
 * write→edit with no journaled anchor between them therefore chain
 * edit.before = write.after instead of both resetting to the parent-read initial.
 * The shared judgment requires every candidate to be bound exactly once in trace
 * order; a missing/mismatched attestation fails closed (never guessed). Guest text
 * never reaches these attestations.
 */
import {
  type ResultWriteRecord,
  type ResultWriteSnapshot,
  type ResultWriteToolWriteAttestation,
  reasoningToolWriteCandidate,
  strictResultWriteEvalInvocations,
} from './reasoning-result-write.mjs';
import type { ReasoningCommandTrace } from './reasoning-types.js';

/** Ordered attestations for every native/patch tool-write candidate, by trace index. */
export function deriveToolWriteAttestations(
  commandTrace: ReasoningCommandTrace,
  records: ResultWriteRecord[] | null,
  initialArtifact: ResultWriteSnapshot,
  finalArtifact: ResultWriteSnapshot,
): ResultWriteToolWriteAttestation[] {
  const candidates = commandTrace
    .map((entry, index) => ({ index, candidate: reasoningToolWriteCandidate(entry) }))
    .filter((item) => item.candidate !== null);
  if (candidates.length === 0) return [];
  // Positionally align journal records to the trace's strict inline-eval calls,
  // one record per strict segment (splitSegments order), exactly as the shared
  // judgment binds them.
  const recordPositions: Array<{ index: number; record: ResultWriteRecord }> = [];
  let next = 0;
  for (let index = 0; index < commandTrace.length; index += 1) {
    const entry = commandTrace[index];
    if (!entry) continue;
    const invocations = strictResultWriteEvalInvocations(entry.command);
    for (let count = 0; count < invocations.length; count += 1) {
      const record = records?.[next];
      next += 1;
      if (record) recordPositions.push({ index, record });
    }
  }
  // Chain candidates in trace order: each before-state comes from the closest
  // preceding event (a journal record after the previous candidate, or the previous
  // candidate's after-state when none sits between), and each after-state from the
  // closest following journal record's before-state, or the parent-read final.
  let previousAfter = initialArtifact;
  let previousIndex = -1;
  return candidates.map(({ index, candidate }) => {
    let before = previousAfter;
    let after = finalArtifact;
    for (const { index: recordIndex, record } of recordPositions) {
      if (recordIndex < index && recordIndex > previousIndex) before = record.after;
      else if (recordIndex > index) {
        after = record.before;
        break;
      }
    }
    previousAfter = after;
    previousIndex = index;
    return { index, bindingSha256: candidate?.bindingSha256 ?? '', before, after };
  });
}
