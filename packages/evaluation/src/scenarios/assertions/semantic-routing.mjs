/**
 * Applies the explicit semantic-review ledger to assertion values.
 * `null` means that no response prose is authoritative evidence.
 * Registered semantic assertions route every mechanical pre-check result
 * (true or false) to the Judge; only deterministic assertions keep their
 * mechanical verdict. A missing Judge therefore stays inconclusive instead of
 * failing closed on a non-authoritative regex or auto-passing on a keyword hit.
 * A branch may also declare a state gate for a registered semantic assertion: a
 * necessary condition read from durable state. A false gate fails the assertion
 * without a Judge request, because no response prose can stand in for missing
 * state; a true gate still leaves the decision to the Judge.
 *
 * @param {import('../support/types.mjs').AssertionEvaluationInput} input
 * @returns {import('../support/types.mjs').AssertionEvaluation}
 */
export function evaluateScenarioAssertions({ scenario, passes, forbiddens, stateGates = {} }) {
  const passList = Array.isArray(passes) ? passes : [];
  const forbiddenList = Array.isArray(forbiddens) ? forbiddens : [];
  if (
    !scenario ||
    !Array.isArray(scenario.pass) ||
    !Array.isArray(scenario.forbidden) ||
    passList.length !== scenario.pass.length ||
    forbiddenList.length !== scenario.forbidden.length
  ) {
    throw new Error('semantic assertion mapping mismatch');
  }
  const semanticIds = new Set(
    Array.isArray(scenario.semanticReviewAssertions)
      ? scenario.semanticReviewAssertions.map(String)
      : [],
  );
  const knownIds = new Set([
    ...scenario.pass.map((_, index) => `pass-${index + 1}`),
    ...scenario.forbidden.map((_, index) => `forbidden-${index + 1}`),
  ]);
  for (const id of semanticIds) {
    if (!knownIds.has(id)) throw new Error(`unknown semantic assertion: ${id}`);
  }
  for (const [id, gate] of Object.entries(stateGates)) {
    if (!knownIds.has(id)) throw new Error(`unknown state gate: ${id}`);
    if (!semanticIds.has(id)) throw new Error(`state gate on deterministic assertion: ${id}`);
    if (typeof gate !== 'boolean') throw new Error(`state gate must be boolean: ${id}`);
  }
  const stateGateFailures = [...semanticIds].filter((id) => stateGates[id] === false);
  const failedGates = new Set(stateGateFailures);
  /**
   * @param {import('../support/types.mjs').AssertionValue[]} list
   * @param {string} prefix
   */
  const values = (list, prefix) =>
    list.map((value, index) => {
      const id = `${prefix}-${index + 1}`;
      if (value === null && !semanticIds.has(id)) {
        throw new Error(`unregistered semantic requirement: ${id}`);
      }
      if (failedGates.has(id)) return false;
      return semanticIds.has(id) ? null : value;
    });
  const passValues = values(passList, 'pass');
  const forbiddenValues = values(forbiddenList, 'forbidden');
  const semanticReviewRequests = [...semanticIds]
    .filter((assertionId) => !failedGates.has(assertionId))
    .map((assertionId) => {
      const pass = assertionId.startsWith('pass-');
      const index = Number(assertionId.slice(pass ? 5 : 10)) - 1;
      return {
        assertionId,
        criterion: pass ? scenario.pass[index] : scenario.forbidden[index],
        reason:
          'natural-language criterion requires semantic review; no response regex is authoritative',
      };
    });
  return {
    passValues,
    forbiddenValues,
    semanticReviewRequests,
    stateGateFailures,
    mechanicalFailure: [...passValues, ...forbiddenValues].some((value) => value === false),
  };
}
