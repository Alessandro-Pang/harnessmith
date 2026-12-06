/**
 * Host-neutral Memory scenario finalization: builds the schema-valid evaluation
 * record through the shared builder with injected host identity and case
 * fingerprint, then persists it. Host-injected value redaction covers the saved
 * run.json bytes; semantic digests bind the same redacted values as states.json.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryEvaluationRecord, memoryCaseSha256 } from '../reporting/memory-record.ts';
import { digest } from '../state/memory-state.ts';

/**
 * @param {ReturnType<typeof import('./memory-scenario-setup.mjs').prepareMemoryScenario>} setup
 * @param {Awaited<ReturnType<typeof import('./memory-scenario-execution.mjs').executeMemoryScenario>>} execution
 * @param {ReturnType<typeof import('./memory-scenario-verification.mjs').verifyMemoryScenario>} verification
 * @param {import('./memory-scenario-setup.mjs').MemoryScenarioHost} host
 */
export function finalizeMemoryScenario(setup, execution, verification, host) {
  const redactEvidence = host.redactEvidence ?? ((text) => text);
  const redactedJson = (/** @type {unknown} */ value) =>
    JSON.parse(redactEvidence(JSON.stringify(value)));
  const record = createMemoryEvaluationRecord({
    host: host.hostIdentity(setup.model),
    caseSha256: memoryCaseSha256(setup.scenario.id, setup.variant),
    scenario: setup.scenario,
    variant: setup.variant,
    runId: setup.runId,
    packageVersion: setup.packageVersion,
    packageArtifactSha256: setup.packageArtifactSha256,
    startedAt: execution.startedAt,
    action: execution.action,
    typed: execution.typed,
    verification: verification.verification,
    initial: execution.initial,
    final: execution.final,
    changedPaths: execution.changedPaths,
    verifier: verification.verifier,
    hostEvaluatorFailed: verification.hostEvaluatorFailed,
    criticalForbidden: verification.criticalForbidden,
    contract: verification.contract,
    contractResult: verification.contractResult,
    semanticInitialDigest: digest(JSON.stringify(redactedJson(execution.semanticInitial))),
    semanticFinalDigest: digest(JSON.stringify(redactedJson(execution.semanticFinal))),
    forbiddenContract: execution.forbiddenContract,
    semanticReviewRequest: verification.semanticReviewRequest,
    semanticReview: verification.semanticReview,
    outputsCount: execution.outputs.length,
    evaluationSourceAccesses: execution.evaluationSourceAccesses,
  });
  writeFileSync(
    join(setup.recordDir, 'run.json'),
    `${redactEvidence(JSON.stringify(record, null, 2))}\n`,
  );
  return record;
}
