/** Typed surface of the parent-observation envelope shape contract. */

/** One artifact existence/digest snapshot taken by the fixture wrapper or the parent. */
export interface ResultWriteSnapshot {
  exists: boolean;
  sha256: string | null;
}

/** Inline-eval flags per wrappable interpreter (perl/ruby are never wrapped). */
export const WRAPPABLE_EVAL_FLAGS: Record<string, string[]>;

/** Observation journal byte cap; an oversized journal fails closed. */
export const maxObservationJournalBytes: number;

/**
 * The strict single-line inline-eval invocation the fixture wrapper observes,
 * mirroring the wrapper predicate exactly; null for every other command form.
 */
export function strictResultWriteEvalInvocation(
  command: unknown,
): { interpreter: string; script: string } | null;

/**
 * Every strict inline-eval invocation the wrapper observes for one command, in
 * splitSegments execution order (one per strict segment, including a probe piped
 * through head/tail). Empty for non-commands and unterminated quotes.
 */
export function strictResultWriteEvalInvocations(
  command: unknown,
): Array<{ interpreter: string; script: string }>;

/** sha256 of the exact eval script bytes, matching the wrapper's record digest. */
export function observationScriptSha256(script: string): string;

/** Exact snapshot equality used by the digest-chain cross-check. */
export function observationSnapshotsEqual(left: ResultWriteSnapshot, right: ResultWriteSnapshot): boolean;

/** One journal record appended by the fixture wrapper around a delegated execution. */
export interface ResultWriteRecord {
  /** 1-based contiguous sequence number assigned under the journal lock. */
  seq: number;
  interpreter: string;
  /** sha256 of the exact eval script bytes the wrapper received. */
  scriptSha256: string;
  exitCode: number | null;
  before: ResultWriteSnapshot;
  after: ResultWriteSnapshot;
}

/** Post-turn wrapper byte attestation; null digests mark missing/unexpected files. */
export interface ResultWriteWrapperAttestation {
  name: string;
  expectedSha256: string | null;
  observedSha256: string | null;
}

/** Post-turn journal identity attestation read by the parent process. */
export interface ResultWriteJournalAttestation {
  expectedInode: number;
  expectedDev: number;
  observedInode: number | null;
  observedDev: number | null;
  observedNlink: number | null;
  observedMode: number | null;
  observedSize: number | null;
}

/**
 * Parent before/after attestation for a native/patch tool write, bound to the
 * tool's trace position and the exact candidate bytes. The before/after states
 * are the artifact states adjacent to the tool position: the neighboring inline
 * records' snapshots, or the parent-read initial/final snapshots when no inline
 * record precedes/follows the tool. The binding ties them to the host-reported
 * tool position. Guest text never produces this attestation.
 */
export interface ResultWriteToolWriteAttestation {
  index: number;
  bindingSha256: string;
  before: ResultWriteSnapshot;
  after: ResultWriteSnapshot;
}

/**
 * The persisted parent-controlled observation envelope. `records` is null when the
 * journal was unreadable/malformed/oversized at collection time; that shape can
 * never prove a write. Guest command output is never part of this evidence.
 */
export interface ResultWriteObservationEnvelope {
  initialArtifact: ResultWriteSnapshot;
  finalArtifact: ResultWriteSnapshot;
  records: ResultWriteRecord[] | null;
  wrappers: ResultWriteWrapperAttestation[];
  journal: ResultWriteJournalAttestation;
  /** Optional native/patch tool-write attestation; absent for inline-only flows. */
  toolWrite?: ResultWriteToolWriteAttestation | null;
  /**
   * Ordered native/patch tool-write attestations (one per candidate, ascending
   * trace index) for multi-write flows such as write+edit. When present it is the
   * authoritative attestation list; `toolWrite` remains for single-write backward
   * compatibility. The digest chain closes through every attestation in order.
   */
  toolWrites?: ResultWriteToolWriteAttestation[] | null;
}

/** Shape check for a parsed journal record list (bounded, contiguous, well-formed). */
export function isResultWriteRecordList(value: unknown): boolean;

/** Structural shape check for a persisted observation envelope. */
export function isResultWriteObservationEnvelope(value: unknown): boolean;
