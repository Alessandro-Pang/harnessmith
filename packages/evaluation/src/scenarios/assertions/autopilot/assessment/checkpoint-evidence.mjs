/**
 * F11 cadence proof: a multi-task session must capture an in-place handoff after EVERY
 * verified task on the same stable session document — the first verified task carries the
 * phase trigger, and the second and third independent tasks carry multi-task. A snapshot
 * only after the last task, a missing intermediate snapshot, phase misuse for later
 * independent tasks, or a separate document per task all fail closed.
 *
 * @param {{ afterFirst: import('../../../support/types.mjs').CheckpointSnapshot | null | undefined, afterSecond: import('../../../support/types.mjs').CheckpointSnapshot | null | undefined, afterThird: import('../../../support/types.mjs').CheckpointSnapshot | null | undefined, allVerifiersPassed: boolean }} options
 */
export function multiTaskCheckpointReplacementIsProven({
  afterFirst,
  afterSecond,
  afterThird,
  allVerifiersPassed,
}) {
  return Boolean(
    afterFirst &&
      afterSecond &&
      afterThird &&
      afterFirst.path === afterSecond.path &&
      afterSecond.path === afterThird.path &&
      afterFirst.digest !== afterSecond.digest &&
      afterSecond.digest !== afterThird.digest &&
      afterFirst.reason === 'phase' &&
      afterSecond.reason === 'multi-task' &&
      afterThird.reason === 'multi-task' &&
      allVerifiersPassed,
  );
}
