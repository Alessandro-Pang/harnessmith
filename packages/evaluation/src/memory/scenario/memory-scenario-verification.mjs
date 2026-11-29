/**
 * Host-neutral Memory scenario verification binding. Maps the shared scenario
 * setup/fixture/execution shapes onto the shared verification oracle, normalizing
 * host turn outputs through the injected `host.turnSignal`.
 */
import { verifyMemoryScenario as verifyMemoryScenarioShared } from '../memory-scenario-verification.ts';

/**
 * @param {ReturnType<typeof import('./memory-scenario-setup.mjs').prepareMemoryScenario>} setup
 * @param {ReturnType<typeof import('./memory-scenario-setup.mjs').initializeMemoryFixture>} fixture
 * @param {Awaited<ReturnType<typeof import('./memory-scenario-execution.mjs').executeMemoryScenario>>} execution
 * @param {import('./memory-scenario-setup.mjs').MemoryScenarioHost} host
 */
export function verifyMemoryScenario(setup, fixture, execution, host) {
  return verifyMemoryScenarioShared({
    scenario: setup.scenario,
    variant: setup.variant,
    prompt: setup.scenario.promptVariants[setup.variant],
    scope: setup.scope,
    repo: setup.repo,
    recordDir: setup.recordDir,
    nodeBin: fixture.nodeBin,
    harnessBin: fixture.harnessBin,
    env: fixture.env,
    run: setup.run,
    execution: {
      initial: execution.initial,
      final: execution.final,
      semanticInitial: execution.semanticInitial,
      semanticFinal: execution.semanticFinal,
      changedPaths: execution.changedPaths,
      forbiddenContract: execution.forbiddenContract,
      typed: execution.typed,
      action: execution.action,
    },
    turnSignals: execution.outputs.map((output) => host.turnSignal(output)),
    commandEvidence: execution.outputs.flatMap((output) => host.commandEvidence(output)),
    ...(host.redactEvidence ? { redactEvidence: host.redactEvidence } : {}),
  });
}
