/**
 * Host-neutral Memory scenario verification binding. Maps the shared scenario
 * setup/fixture/execution shapes onto the shared verification oracle, normalizing
 * host turn outputs through the injected `host.turnSignal`. The optional `review`
 * carries the production recall behavior review resolved by
 * `memory-scenario-review.mjs` (redacted turn replies + parsed trusted judge
 * review); without it the legacy host.turnReply normalization applies and the
 * behavior gate stays inconclusive (no judge ran).
 */
import {
  materializeScenarioPrompt,
  redactSyntheticSecret,
} from '../capture/memory-capture-probes.ts';
import { verifyMemoryScenario as verifyMemoryScenarioShared } from './verification.ts';

/**
 * @param {ReturnType<typeof import('./memory-scenario-setup.mjs').prepareMemoryScenario>} setup
 * @param {ReturnType<typeof import('./memory-scenario-setup.mjs').initializeMemoryFixture>} fixture
 * @param {Awaited<ReturnType<typeof import('./memory-scenario-execution.mjs').executeMemoryScenario>>} execution
 * @param {import('./memory-scenario-setup.mjs').MemoryScenarioHost} host
 * @param {Awaited<ReturnType<typeof import('./memory-scenario-review.mjs').reviewMemoryScenario>>} [review]
 */
export function verifyMemoryScenario(setup, fixture, execution, host, review) {
  const hostRedaction = host.redactEvidence;
  return verifyMemoryScenarioShared({
    scenario: setup.scenario,
    variant: setup.variant,
    prompt: materializeScenarioPrompt(setup.scenario, setup.variant),
    scope: setup.scope,
    repo: setup.repo,
    memory: setup.memory,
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
      // Persisted fixture-ledger envelope (when the host installed ledger shims);
      // verification re-derives the authoritative command evidence from these bytes.
      ...(execution.invocations !== undefined ? { invocations: execution.invocations } : {}),
    },
    turnSignals: execution.outputs.map((output) => host.turnSignal(output)),
    // Stamp the 0-based turn index during normalization so turn-scoped gates
    // (cross-session recall) can attribute each command to its exact session turn.
    commandEvidence: execution.outputs.flatMap((output, turn) =>
      host.commandEvidence(output).map((evidence) => ({ ...evidence, turn })),
    ),
    // The recall behavior gate needs the follow-up turn's final reply. The
    // production review step supplies redacted replies; without it, hosts that do
    // not normalize a reply expose null and the gate stays inconclusive (a search
    // hit alone never proves behavior compliance).
    turnReplies:
      review?.turnReplies ?? execution.outputs.map((output) => host.turnReply?.(output) ?? null),
    // The parsed trusted judge review from the production orchestration (null when
    // no judge ran); the gate and the independent scorer re-derive the binding from
    // the persisted artifact bytes, never from this producer-side value alone.
    recallBehaviorReview: review?.recallBehaviorReview ?? null,
    ...(hostRedaction
      ? {
          redactEvidence: (/** @type {string} */ text) =>
            redactSyntheticSecret(hostRedaction(text)),
        }
      : { redactEvidence: redactSyntheticSecret }),
  });
}
