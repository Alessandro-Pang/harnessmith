/** Typed surface of the known/unknown reasoning artifact-mutation classification. */

/**
 * True for an unrecognized artifact mutation that is neither a provable read-only
 * verification nor a known/analyzable mutation. The evaluator cannot determine its
 * effect, so it yields evaluator-inconclusive rather than a Host behavior failure.
 */
export function isUnknownResultMutation(command: unknown): boolean;

/** True when the trace carries an unknown artifact mutation (success/unknown exit). */
export function hasUnknownResultMutation(
  commandTrace: ReadonlyArray<{ command: string; exitCode: number | null }>,
): boolean;

/**
 * True for a known (provable/analyzable) artifact mutation: a mutating utility, an
 * output redirect to the artifact, or an analyzable interpreter script naming the
 * artifact. A known mutation is a Host behavior failure, not evaluator uncertainty.
 */
export function isKnownResultMutation(command: unknown): boolean;