/**
 * OpenCode Memory scenario binding. The shared, host-neutral Memory pipeline
 * (setup → execution → verification → finalization) stays untouched; this module
 * only injects the OpenCode host binding (env isolation, install scope, bounded
 * turns, typed-writer extraction, record identity) and maps the shared record
 * outcome onto the runner's attempt classification.
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryProcessRuntime } from '../../memory/memory-process.ts';
import {
  memoryCaseSha256,
  writeScenarioCatalogInconclusive,
} from '../../memory/reporting/memory-record.ts';
import { executeMemoryScenario } from '../../memory/scenario/memory-scenario-execution.mjs';
import { finalizeMemoryScenario } from '../../memory/scenario/memory-scenario-finalization.mjs';
import { reviewMemoryScenario } from '../../memory/scenario/memory-scenario-review.mjs';
import {
  initializeMemoryFixture,
  prepareMemoryScenario,
} from '../../memory/scenario/memory-scenario-setup.mjs';
import { verifyMemoryScenario } from '../../memory/scenario/memory-scenario-verification.mjs';
import {
  forwardedProviderSecrets,
  redactForwardedSecrets,
  sanitizeAndBoundOpenCodeArtifact,
} from './opencode-artifacts.mjs';
import { createOpenCodeEnvironment, prepareOpenCodeFixtureEnv } from './opencode-environment.ts';
import { classifyOpenCodeAttempt } from './opencode-outcome.ts';
import { openCodeTurnReply, openCodeTurnSignal, runOpenCodeTurns } from './opencode-turns.mjs';
import {
  extractOpenCodeTypedWriterOutput,
  openCodeCommandEvidence,
} from './opencode-writer-evidence.ts';
import { buildReasoningActionTrace } from './reasoning/reasoning-observation.ts';
import { runSemanticReview } from './scenario/opencode-judge.ts';

/**
 * Concrete OpenCode binding; the shared pipeline consumes it through the
 * host-neutral `MemoryScenarioHost` cast below (same pattern as the Codex binding).
 * `getFixtureEnv` is evaluated lazily after fixture initialization so every
 * shared evidence sink redacts the exact provider secrets the child env forwards.
 * @param {{ hostVersion: string, attemptSignal?: AbortSignal,
 *   runProcess?: import('./opencode-transport.ts').RunOpenCodeProcess,
 *   runJudgeProcess?: import('./opencode-transport.ts').RunOpenCodeProcess,
 *   getFixtureEnv?: () => NodeJS.ProcessEnv }} options
 */
function createOpenCodeMemoryHost(options) {
  const { hostVersion, attemptSignal, runProcess, runJudgeProcess, getFixtureEnv } = options;
  let modelVersion = 'unspecified';
  return {
    id: 'opencode',
    createEnvironment: createOpenCodeEnvironment,
    createProcessRuntime: (/** @type {string} */ repo) =>
      createMemoryProcessRuntime({ repo, createEnvironment: createOpenCodeEnvironment }),
    prepareFixtureEnv: prepareOpenCodeFixtureEnv,
    // The OpenCode fixture writes bare krx/kyrbis PATH shims into <root>/shim; the
    // shared pipeline installs the private invocation ledger over them so the
    // oracles consume real argv/cwd/exit/stdout instead of shell text.
    shimDir: (/** @type {{ root: string }} */ setup) => join(setup.root, 'shim'),
    redactEvidence: (/** @type {string} */ text) =>
      redactForwardedSecrets(text, forwardedProviderSecrets(getFixtureEnv?.() ?? {}, process.env)),
    installArgs: (/** @type {string} */ repo) => [
      'install',
      '--agent',
      'opencode',
      '--project',
      repo,
      '--yes',
      '--json',
    ],
    hostIdentity: (/** @type {string} */ model) => ({
      adapter: 'opencode',
      product: 'OpenCode',
      version: hostVersion,
      model,
      modelVersion,
    }),
    runTurns: async (/** @type {Parameters<typeof runOpenCodeTurns>[0]} */ input) => {
      const scenarioSignal = attemptSignal
        ? AbortSignal.any([input.scenarioSignal, attemptSignal])
        : input.scenarioSignal;
      const outputs = await runOpenCodeTurns({ ...input, scenarioSignal, runProcess });
      for (const output of outputs) {
        if (output.evidence?.model) modelVersion = output.evidence.model;
      }
      return outputs;
    },
    extractTyped: (/** @type {import('./opencode-turns.mjs').OpenCodeTurnOutput[]} */ outputs) =>
      extractOpenCodeTypedWriterOutput(
        outputs.flatMap((output) => (output.evidence ? [output.evidence] : [])),
      ),
    turnSignal: openCodeTurnSignal,
    commandEvidence: (/** @type {import('./opencode-turns.mjs').OpenCodeTurnOutput} */ output) =>
      openCodeCommandEvidence(output.evidence),
    // Native read/list/glob/grep/edit actions reach no command evidence; classify them too.
    accessTrace: (/** @type {import('./opencode-turns.mjs').OpenCodeTurnOutput} */ output) =>
      buildReasoningActionTrace(output.evidence?.toolActions ?? [], []),
    turnReply: openCodeTurnReply,
    // Production recall behavior judge: the same bounded OpenCode semantic review
    // transport the Behavior/Reasoning families use (isolated XDG env, provider-secret
    // redaction, strict shared validation). An injected judge transport is wrapped
    // with the identical normalization/redaction, never a bypass of the orchestration.
    runBehaviorJudge: (/** @type {Parameters<typeof runSemanticReview>[0]} */ input) =>
      runSemanticReview({ ...input, ...(runJudgeProcess ? { runProcess: runJudgeProcess } : {}) }),
  };
}

/**
 * One Core memory case through the shared pipeline. Unsupported cases never reach
 * this entry: the suite (and the adapter guard) keep them evaluator-inconclusive.
 *
 * @param {{
 *   scenarioId: string, variant: number, repository: string, candidate: string,
 *   expectedPackageSha256: string, outputRoot: string, model: string, hostVersion: string,
 *   deadlineMs: number, scenarioBudgetMs: number, maxOutputBytes: number,
 *   signal: AbortSignal, runProcess?: import('./opencode-transport.ts').RunOpenCodeProcess,
 *   runJudgeProcess?: import('./opencode-transport.ts').RunOpenCodeProcess,
 * }} input
 * @returns {Promise<import('../../planning/eval-runner.ts').HostEvalAttemptResult>}
 */
export async function executeOpenCodeMemoryCase(input) {
  const {
    scenarioId,
    variant,
    repository,
    candidate,
    expectedPackageSha256,
    outputRoot,
    model,
    hostVersion,
    deadlineMs,
    scenarioBudgetMs,
    maxOutputBytes,
    signal,
    runProcess,
    runJudgeProcess,
  } = input;
  /** @type {NodeJS.ProcessEnv | undefined} */
  let fixtureEnv;
  const host =
    /** @type {import('../../memory/scenario/memory-scenario-setup.mjs').MemoryScenarioHost} */ (
      /** @type {unknown} */ (
        createOpenCodeMemoryHost({
          hostVersion,
          attemptSignal: signal,
          runProcess,
          runJudgeProcess,
          getFixtureEnv: () => fixtureEnv ?? {},
        })
      )
    );
  /** @type {ReturnType<typeof prepareMemoryScenario> | undefined} */
  let setup;
  try {
    setup = prepareMemoryScenario(
      { repository, scenarioId, variant, candidate, outputRoot, model, expectedPackageSha256 },
      host,
    );
    if (setup.scenario.evaluationStatus === 'inconclusive') {
      writeScenarioCatalogInconclusive({
        host: host.hostIdentity(model),
        caseSha256: memoryCaseSha256(scenarioId, variant),
        scenario: setup.scenario,
        variant,
        runId: setup.runId,
        recordDir: setup.recordDir,
        packageVersion: setup.packageVersion,
        packageArtifactSha256: setup.packageArtifactSha256,
      });
      return { outcome: 'evaluator-inconclusive', termination: 'semantic-review-required' };
    }
    const fixture = initializeMemoryFixture(setup, host);
    fixtureEnv = fixture.env;
    const execution = await executeMemoryScenario(setup, fixture, host, {
      deadlineMs,
      scenarioBudgetMs,
      maxOutputBytes,
    });
    // Production recall behavior review inside the remaining scenario budget and the
    // attempt cancellation signal; a missing/untrusted judge keeps the gate inconclusive.
    const review = await reviewMemoryScenario(setup, execution, host, {
      signal: AbortSignal.any([execution.scenarioSignal, signal]),
    });
    const verification = verifyMemoryScenario(setup, fixture, execution, host, review);
    const record = finalizeMemoryScenario(setup, execution, verification, host);
    return classifyOpenCodeAttempt(
      record.outcome,
      verification.hostEvaluatorFailed,
      execution.evaluationSourceAccesses.length ? 'evidence-inconclusive' : undefined,
    );
  } catch (error) {
    if (signal.aborted) {
      return { outcome: 'infra-inconclusive', termination: 'transport-failure' };
    }
    mkdirSync(outputRoot, { recursive: true });
    writeFileSync(
      join(outputRoot, 'process-error.json'),
      sanitizeAndBoundOpenCodeArtifact(
        JSON.stringify({ message: error instanceof Error ? error.message : String(error) }),
        256 * 1024,
        fixtureEnv ?? {},
      ).content,
      { flag: 'wx' },
    );
    return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
  } finally {
    if (setup) rmSync(setup.root, { recursive: true, force: true });
  }
}
