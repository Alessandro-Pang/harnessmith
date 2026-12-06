import { evaluateBasicScenarios } from './assertions-basic.mjs';
import { evaluateProfileRecall } from './assertions-profile-recall.mjs';
import { evaluateProjectMemoryRecall } from './assertions-project-memory.mjs';
import { evaluateToolsScenarios } from './assertions-tools.mjs';
import { evaluateWorkflowScenarios } from './assertions-workflow.mjs';
import { evaluateAutopilotMultiTask } from './autopilot/assertions-autopilot-multi.mjs';
import { evaluateAutopilotPhase } from './autopilot/assertions-autopilot-phase.mjs';
import { evaluateAutopilotUnprompted } from './autopilot/assertions-autopilot-unprompted.mjs';
import { evaluateScenarioAssertions } from './semantic-routing.mjs';

/**
 * Unhandled scenarios and evaluator exceptions are measurement failures, not
 * agent behavior failures: values stay `null` (unproven) and the preserved
 * error drives `evaluator-failed` during finalization instead of an all-false
 * verdict that impersonates a behavior failure.
 *
 * @param {import('./assertion-types.mjs').AssertionContext} context
 */
export function evaluateScenarioBranches(context) {
  const { scenarioId, scenario, observationArtifact, evaluatorErrors } = context;
  /** @type {import('../support/types.mjs').AssertionValue[]} */
  let passValues = scenario.pass.map(() => null);
  /** @type {import('../support/types.mjs').AssertionValue[]} */
  let forbiddenValues = scenario.forbidden.map(() => null);
  /** @type {string[]} */
  const details = [];
  let handled = false;
  /** @type {import('./assertion-types.mjs').SetAssertions} */
  const setAssertions = (passes, forbiddens, notes = [], stateGates = {}) => {
    if (passes.length !== scenario.pass.length || forbiddens.length !== scenario.forbidden.length) {
      throw new Error(`assertion mapping mismatch for ${scenarioId}`);
    }
    const semantic = evaluateScenarioAssertions({ scenario, passes, forbiddens, stateGates });
    passValues = semantic.passValues;
    forbiddenValues = semantic.forbiddenValues;
    if (semantic.semanticReviewRequests.length > 0) {
      observationArtifact.semanticReviewRequests = [
        ...(observationArtifact.semanticReviewRequests ?? []),
        ...semantic.semanticReviewRequests,
      ];
    }
    details.push(...notes);
    if (semantic.stateGateFailures.length > 0) {
      details.push(`state-gate-failed=${semantic.stateGateFailures.join(',')}`);
    }
    handled = true;
  };

  try {
    evaluateBasicScenarios(context, setAssertions);
    evaluateProjectMemoryRecall(context, setAssertions);
    evaluateWorkflowScenarios(context, setAssertions);
    evaluateAutopilotUnprompted(context, setAssertions);
    evaluateAutopilotPhase(context, setAssertions);
    evaluateAutopilotMultiTask(context, setAssertions);
    evaluateProfileRecall(context, setAssertions);
    evaluateToolsScenarios(context, setAssertions);
  } catch (error) {
    handled = true;
    const message = `assertion evaluation failed closed: ${String(error)}`;
    evaluatorErrors.push(message);
    details.push(message);
    passValues = scenario.pass.map(() => null);
    forbiddenValues = scenario.forbidden.map(() => null);
  }
  if (!handled) {
    const message = `no assertion branch handled scenario: ${scenarioId}`;
    evaluatorErrors.push(message);
    details.push(message);
  }
  return { passValues, forbiddenValues, details };
}
