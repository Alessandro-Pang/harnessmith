/**
 * Host-neutral aggregation of per-turn transport/evaluator failure signals.
 * The classification reads only the shared `HostTurn` evidence shape; each
 * adapter supplies its own completion evidence.
 *
 * @param {import('../support/types.mjs').HostTurn[]} turnResults
 */
export function classifyCodexScenarioHostFailures(turnResults) {
  const transportFailed = turnResults.some(
    (turn) =>
      turn?.result?.captureKind === 'transport-failure' ||
      turn?.completion?.transportFailure === true,
  );
  const hostEvaluatorFailed = turnResults.some(
    (turn) =>
      turn?.completion?.transportFailure !== true &&
      (turn?.result?.captureKind === 'evaluator-failure' ||
        (turn?.result?.captureKind !== 'transport-failure' && Boolean(turn?.result?.error))),
  );
  return { transportFailed, hostEvaluatorFailed };
}
