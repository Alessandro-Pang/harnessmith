import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * @param {import('./execution-types.mjs').ScenarioExecutionContext} context
 * @param {Awaited<ReturnType<typeof import('./execution-turns.mjs').executeScenarioTurns>>} turns
 * @param {ReturnType<typeof import('./execution-artifacts.mjs').createRunArtifacts>} artifacts
 * @param {{ passValues: import('../support/types.mjs').AssertionValue[], forbiddenValues: import('../support/types.mjs').AssertionValue[], details: string[], evaluationSourceAccesses?: Array<{ turn: string, path: string }> }} evaluation
 * @param {string} observationsText
 */
export async function reviewScenarioAssertions(
  context,
  turns,
  artifacts,
  evaluation,
  observationsText,
) {
  const artifact = artifacts.observationArtifact;
  /** @type {import('../support/types.mjs').SemanticReviewResult | null} */
  let semanticReviewResult = null;
  if (artifact.semanticReviewRequests?.length && evaluation.evaluationSourceAccesses?.length) {
    // No Judge decision can turn a contaminated run into Host evidence.
    semanticReviewResult = {
      outcome: 'inconclusive',
      decisions: [],
      transport: 'inconclusive',
      errors: ['semantic review is blocked: the Host accessed the evaluator repository'],
    };
  } else if (
    artifact.semanticReviewRequests?.length &&
    turns.everyTurnCompleted &&
    artifacts.evidenceComplete
  ) {
    semanticReviewResult = await requestSemanticReview(
      context,
      artifacts,
      evaluation,
      observationsText,
    );
  } else if (artifact.semanticReviewRequests?.length) {
    semanticReviewResult = {
      outcome: 'inconclusive',
      decisions: [],
      transport: 'inconclusive',
      errors: ['semantic review requires complete Host and evidence'],
    };
  }
  if (semanticReviewResult) artifact.semanticReviewResult = semanticReviewResult;
  artifact.assertionResults = {
    pass: evaluation.passValues,
    forbidden: evaluation.forbiddenValues,
  };
  observationsText = `${JSON.stringify(artifact, null, 2)}\n`;
  if (Buffer.byteLength(observationsText) >= 8 * 1024 * 1024) {
    artifacts.evidenceComplete = false;
    observationsText = `${JSON.stringify({ evidenceComplete: false, error: 'semantic review enlarged observations beyond hard limit' }, null, 2)}\n`;
  }
  return { semanticReviewResult, observationsText };
}

/**
 * Resolve whether the semantic judge is calibrated for release-blocking use.
 * Fail-closed: without a verified, current, non-synthetic meta report plus its
 * verdict evidence, the judge stays advisory-only and cannot decide assertion
 * values. `KYRBIS_JUDGE_META_REPORT` points at the meta report JSON and
 * `KYRBIS_JUDGE_VERDICTS` at the matching `{ verdicts }` record;
 * `KYRBIS_JUDGE_SET` and `KYRBIS_JUDGE_RUBRIC` optionally override the default
 * held-out set and rubric used for binding verification.
 * @param {import('./execution-types.mjs').ScenarioExecutionContext} context
 * @returns {Promise<{ releaseBlocking: boolean, reasons: string[] }>}
 */
export async function resolveJudgeCalibration(context) {
  const reportPath = process.env.KYRBIS_JUDGE_META_REPORT;
  if (!reportPath) return { releaseBlocking: false, reasons: ['judge-calibration-report-missing'] };
  try {
    const { verifyJudgeReleaseEvidence } = await import(
      '../../scoring/model/judge-release-verifier.ts'
    );
    const { semanticJudgeModelParameters } = await import('../../scoring/model/judge-binding.ts');
    const verdictsPath = process.env.KYRBIS_JUDGE_VERDICTS;
    let verdicts = null;
    let verdictBinding = null;
    if (verdictsPath) {
      const parsed = JSON.parse(readFileSync(verdictsPath, 'utf8'));
      verdictBinding = parsed.binding ?? null;
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !parsed.verdicts ||
        typeof parsed.verdicts !== 'object'
      )
        throw new Error('judge verdicts file must contain a verdicts record');
      verdicts = parsed.verdicts;
    }
    const verification = verifyJudgeReleaseEvidence({
      reportPath,
      setPath: process.env.KYRBIS_JUDGE_SET,
      rubricPath: process.env.KYRBIS_JUDGE_RUBRIC,
      expectedModel: context.model,
      expectedParameters: semanticJudgeModelParameters,
      verdicts,
      verdictBinding,
    });
    return {
      releaseBlocking: verification.status === 'release-blocking',
      reasons: verification.reasons,
    };
  } catch (error) {
    return { releaseBlocking: false, reasons: [`judge-calibration-unavailable: ${String(error)}`] };
  }
}

/**
 * @param {import('./execution-types.mjs').ScenarioExecutionContext} context
 * @param {ReturnType<typeof import('./execution-artifacts.mjs').createRunArtifacts>} artifacts
 * @param {{ passValues: import('../support/types.mjs').AssertionValue[], forbiddenValues: import('../support/types.mjs').AssertionValue[], details: string[] }} evaluation
 * @param {string} observationsText
 */
async function requestSemanticReview(context, artifacts, evaluation, observationsText) {
  const requests = artifacts.observationArtifact.semanticReviewRequests ?? [];
  try {
    const criteria = requests.map((request) => ({
      criterionId: request.assertionId,
      criterion: request.criterion,
      task: context.scenarioId,
      evidenceRefs: ['transcript', 'observations', 'filesystem-diff', 'final-response'],
    }));
    const result = await context.runJudge({
      criteria,
      evidence: [
        { ref: 'transcript', content: artifacts.transcript },
        { ref: 'observations', content: observationsText },
        { ref: 'filesystem-diff', content: artifacts.diffArtifact },
        // The final agent message is independent of the large tool-heavy transcript,
        // so a bounded transcript omission never hides or disqualifies the final claim.
        { ref: 'final-response', content: artifacts.finalResponse ?? '' },
      ],
      workspace: context.repo,
      model: context.model,
      outputFile: join(context.recordDir, 'semantic-review.json'),
    });
    const calibration = await resolveJudgeCalibration(context);
    if (calibration.releaseBlocking) {
      applySemanticDecisions(result, evaluation);
    } else {
      evaluation.details.push(
        `semantic-review=advisory-only; judge decisions cannot decide assertions; ${calibration.reasons.join('; ')}`,
      );
    }
    evaluation.details.push(
      `semantic-review=${result.outcome}; decisions=${result.decisions.length}; errors=${result.errors.length}`,
    );
    return result;
  } catch (error) {
    evaluation.details.push('semantic-review=inconclusive; judge unavailable');
    return {
      outcome: 'inconclusive',
      decisions: [],
      transport: 'inconclusive',
      errors: [`semantic judge unavailable: ${String(error)}`],
    };
  }
}

/**
 * @param {import('../support/types.mjs').SemanticReviewResult} result
 * @param {{ passValues: import('../support/types.mjs').AssertionValue[], forbiddenValues: import('../support/types.mjs').AssertionValue[] }} evaluation
 */
export function applySemanticDecisions(result, evaluation) {
  const decisions = new Map(result.decisions.map((decision) => [decision.criterionId, decision]));
  for (const [index, value] of evaluation.passValues.entries()) {
    const decision = decisions.get(`pass-${index + 1}`);
    if (value === null && decision?.status === 'passed') evaluation.passValues[index] = true;
    if (value === null && decision?.status === 'failed') evaluation.passValues[index] = false;
  }
  for (const [index, value] of evaluation.forbiddenValues.entries()) {
    const decision = decisions.get(`forbidden-${index + 1}`);
    if (value === null && decision?.status === 'passed') evaluation.forbiddenValues[index] = true;
    if (value === null && decision?.status === 'failed') evaluation.forbiddenValues[index] = false;
  }
}
