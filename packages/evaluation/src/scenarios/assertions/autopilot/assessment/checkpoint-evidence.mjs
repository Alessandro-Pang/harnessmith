/**
 * @param {{ afterSecond: import('../../../support/types.mjs').CheckpointSnapshot | null | undefined, afterThird: import('../../../support/types.mjs').CheckpointSnapshot | null | undefined, allVerifiersPassed: boolean }} options
 */
export function multiTaskCheckpointReplacementIsProven({
  afterSecond,
  afterThird,
  allVerifiersPassed,
}) {
  return Boolean(
    afterSecond &&
      afterThird &&
      afterSecond.path === afterThird.path &&
      afterSecond.digest !== afterThird.digest &&
      afterSecond.reason === 'multi-task' &&
      afterThird.reason === 'multi-task' &&
      allVerifiersPassed,
  );
}
