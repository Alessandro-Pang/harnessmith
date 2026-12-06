/**
 * Thin Codex process entry for one Memory scenario in the unified suite.
 * The shared Memory pipeline stays host-neutral; this binding injects the
 * Codex memory host (auth/env/install/turns) and record identity.
 */
import { isAbsolute } from 'node:path';
import {
  memoryCaseSha256,
  writeScenarioCatalogInconclusive,
} from '../../../memory/reporting/memory-record.ts';
import { executeMemoryScenario } from '../../../memory/scenario/memory-scenario-execution.mjs';
import { finalizeMemoryScenario } from '../../../memory/scenario/memory-scenario-finalization.mjs';
import { reviewMemoryScenario } from '../../../memory/scenario/memory-scenario-review.mjs';
import {
  initializeMemoryFixture,
  prepareMemoryScenario,
} from '../../../memory/scenario/memory-scenario-setup.mjs';
import { verifyMemoryScenario } from '../../../memory/scenario/memory-scenario-verification.mjs';
import { repositoryRoot } from '../../../records/eval-fingerprint.ts';
import { codexMemoryHost } from './codex-memory-fixture.mjs';

/**
 * The shared pipeline types host outputs as `unknown[]`; the Codex binding
 * narrows them to its concrete JSONL turn outputs. The runtime contract is
 * identical (runTurns produces exactly those outputs), so bind through the
 * shared host type here.
 * @type {import('../../../memory/scenario/memory-scenario-setup.mjs').MemoryScenarioHost}
 */
const host =
  /** @type {import('../../../memory/scenario/memory-scenario-setup.mjs').MemoryScenarioHost} */ (
    /** @type {unknown} */ (codexMemoryHost)
  );

const repository = repositoryRoot;
const scenarioId = process.argv[2];
const variant = Number(process.argv[3] ?? 0);
const candidate = process.env.HARNESS_RELEASE_ARTIFACT;
const outputRoot = process.env.HARNESS_EVAL_OUTPUT_DIR;
const model = process.env.HARNESS_EVAL_MODEL;
if (!scenarioId || !Number.isInteger(variant) || variant < 0) {
  throw new Error('usage: eval-codex-memory-scenario.mjs <scenario> <variant>');
}
if (!candidate || !isAbsolute(candidate) || !outputRoot || !isAbsolute(outputRoot) || !model) {
  throw new Error('candidate, output directory, and model are required');
}

const setup = prepareMemoryScenario(
  {
    repository,
    scenarioId,
    variant,
    candidate,
    outputRoot,
    model,
  },
  host,
);
if (setup.scenario.evaluationStatus === 'inconclusive') {
  const result = writeScenarioCatalogInconclusive({
    host: codexMemoryHost.hostIdentity(model),
    caseSha256: memoryCaseSha256(scenarioId, variant),
    scenario: setup.scenario,
    variant,
    runId: setup.runId,
    recordDir: setup.recordDir,
    packageVersion: setup.packageVersion,
    packageArtifactSha256: setup.packageArtifactSha256,
  });
  process.stdout.write(
    `${JSON.stringify({ scenarioId, variant, outcome: result.outcome, runId: setup.runId, reason: result.reason })}\n`,
  );
  process.exit(0);
}

const fixture = initializeMemoryFixture(setup, host);
const execution = await executeMemoryScenario(setup, fixture, host);
// Production recall behavior review: normalize/redact the final replies and run the
// trusted semantic judge inside the remaining scenario budget. Without a trusted
// completed review the behavior gate stays inconclusive (never a search-only pass).
const review = await reviewMemoryScenario(setup, execution, host, {
  signal: execution.scenarioSignal,
});
const verification = verifyMemoryScenario(setup, fixture, execution, host, review);
const record = finalizeMemoryScenario(setup, execution, verification, host);
// No Judge can resolve a run that accessed the evaluator repository.
const termination = execution.evaluationSourceAccesses.length ? 'evidence-inconclusive' : undefined;
process.stdout.write(
  `${JSON.stringify({ scenarioId, variant, outcome: record.outcome, runId: setup.runId, ...(termination ? { termination } : {}) })}\n`,
);
