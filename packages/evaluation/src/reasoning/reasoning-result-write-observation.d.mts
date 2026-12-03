/** Typed surface of the parent-controlled result-write judgment. */
import type { ResultWriteObservationEnvelope } from './reasoning-observation-envelope.mjs';
import type { ReasoningNativeAction } from './reasoning-types.js';

/**
 * The result-write position from a persisted trace plus the persisted parent
 * observation envelope: unrecognized mutations invalidate it; an inconsistent or
 * misaligned envelope invalidates it; otherwise only the first proven inline-eval
 * write or the single attested native/patch tool write counts. Shared by observers
 * and the independent scorer.
 */
export function provenResultWriteIndex(
  commandTrace: ReadonlyArray<{
    command: string;
    output: string;
    exitCode: number | null;
    native?: ReasoningNativeAction;
  }>,
  observation: ResultWriteObservationEnvelope | null | undefined,
): number;

/**
 * Whether the result-write evidence is uncertain (evaluator-inconclusive): an
 * unknown artifact mutation, or a native/patch tool-write candidate whose
 * observation chain cannot close with no known mutation. Shared by observers and
 * the independent scorer.
 */
export function reasoningResultWriteUncertain(
  commandTrace: ReadonlyArray<{
    command: string;
    output: string;
    exitCode: number | null;
    native?: ReasoningNativeAction;
  }>,
  observation: ResultWriteObservationEnvelope | null | undefined,
): boolean;

/**
 * The tool-write candidate binding for one trace entry (native descriptor or
 * apply_patch/patch command bytes), or null when the entry is not a successful
 * artifact-targeting tool write.
 */
export function reasoningToolWriteCandidate(entry: unknown): { bindingSha256: string } | null;
