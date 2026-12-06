/**
 * Host-neutral Memory scenario execution: independent before/after state capture,
 * the ordinary-project-files forbidden contract, and host turn execution through
 * the injected `host` binding. Typed-writer extraction uses the shared
 * operation-scoped contract over the adapter-normalized command evidence.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  materializeScenarioPrompt,
  redactSyntheticSecret,
} from '../capture/memory-capture-probes.ts';
import { isMemoryAction } from '../catalog/memory-catalog.ts';
import { planMemoryScenarioSessions } from '../catalog/memory-core-scenarios.ts';
import {
  extractTypedWriterOutput,
  memoryOperationRequiresCommand,
  reconcileHandoffCreatedUpdate,
  reconcileTypedWriterWithState,
} from '../evidence/host-evidence.mjs';
import {
  collectHarnessInvocations,
  deriveLedgerCommandEvidence,
} from '../evidence/host-invocation-ledger.mjs';
import {
  evaluateRepositoryForbiddenContract,
  snapshotRegularFileTree,
} from '../state/memory-snapshot.mjs';
import { memoryEvaluationSourceAccesses } from './memory-evaluation-source.mjs';

/**
 * Resolve the in-process limit overrides against the shared `HARNESS_EVAL_*`
 * environment contract used by disposable evaluator processes and derive the
 * scenario abort signal. Validation is unchanged: the output cap must be an
 * integer from 1 to 1048576.
 * @param {{ deadlineMs?: number, scenarioBudgetMs?: number, maxOutputBytes?: number }} limits
 * @returns {{ scenarioSignal: AbortSignal, maxOutputBytes: number }}
 */
function resolveScenarioLimits(limits) {
  const configuredDeadline = Number(
    limits.deadlineMs ?? process.env.HARNESS_EVAL_DEADLINE_MS ?? '0',
  );
  const configuredBudget = Number(
    limits.scenarioBudgetMs ?? process.env.HARNESS_EVAL_SCENARIO_BUDGET_MS ?? '900000',
  );
  const maxOutputBytes = Number(
    limits.maxOutputBytes ?? process.env.HARNESS_EVAL_MAX_OUTPUT_BYTES ?? '1048576',
  );
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > 1_048_576) {
    throw new Error('Memory Host output limit must be an integer from 1 to 1048576');
  }
  const remainingMs =
    configuredDeadline > 0 ? Math.max(1, configuredDeadline - Date.now()) : configuredBudget;
  return { scenarioSignal: AbortSignal.timeout(Math.min(900_000, remainingMs)), maxOutputBytes };
}

/**
 * Collect, redact, and persist the fixture ledger envelope, then derive the
 * authoritative command evidence from the exact saved bytes. Turn attribution comes
 * from the adapter-stamped journal ranges; a missing/invalid range fails closed.
 * @param {import('../evidence/host-invocation-ledger.mjs').HarnessInvocationChannel} channel
 * @param {unknown[]} outputs
 * @param {string} recordDir
 * @param {(text: string) => string} redactEvidence
 * @param {(output: unknown) => { completed: boolean }} turnSignal
 * @returns {{ invocations: Record<string, unknown>, ledgerCommands: import('../evidence/host-evidence.mjs').HostCommandEvidence[] | null }}
 */
function collectScenarioLedger(channel, outputs, recordDir, redactEvidence, turnSignal) {
  const collected = collectHarnessInvocations(channel);
  const turnRanges = outputs.map((output, turn) => {
    const range =
      /** @type {{ invocationRange?: { start?: unknown, end?: unknown, turnId?: unknown } }} */ (
        output
      ).invocationRange;
    return {
      turn,
      start: typeof range?.start === 'number' ? range.start : -1,
      end: typeof range?.end === 'number' ? range.end : -1,
      completed: turnSignal(output).completed === true,
      // Bind the range to the evaluator turn token the adapter injected; a missing
      // token stamps null and derivation fails closed (never count-only attribution).
      turnId: typeof range?.turnId === 'string' ? range.turnId : null,
    };
  });
  const redactedRecords =
    collected.records?.map((record) => ({
      ...record,
      argv: record.argv.map((token) => redactEvidence(token)),
      cwd: redactEvidence(record.cwd),
      stdout: redactEvidence(record.stdout),
      stderr: redactEvidence(record.stderr),
    })) ?? null;
  const invocations = { ...collected, records: redactedRecords, turnRanges };
  writeFileSync(join(recordDir, 'invocations.json'), `${JSON.stringify(invocations, null, 2)}\n`);
  const derived = deriveLedgerCommandEvidence(invocations);
  return { invocations, ledgerCommands: 'failure' in derived ? null : derived.commands };
}

/**
 * Resolve the typed writer observation from the authoritative command evidence
 * (ledger when installed, else host text normalization). Extraction is scoped to
 * the scenario operation's OWN candidate commands FIRST (review F1): a legitimate
 * close/supersede after the target capture never overwrites its observation. Then
 * reconcile a later idempotent re-run with the independent state transition: the
 * operation's OWN matching write output is kept only when the transition confirms
 * it (never a blanket created pass).
 * @param {import('../catalog/memory-catalog.ts').MemoryScenario} scenario
 * @param {{ invocationLedger?: import('../evidence/host-invocation-ledger.mjs').HarnessInvocationChannel }} fixture
 * @param {import('./memory-scenario-setup.mjs').MemoryScenarioHost} host
 * @param {unknown[]} outputs
 * @param {string} recordDir
 * @param {(text: string) => string} redactEvidence
 * @param {string} inferredAction
 * @param {{ repo: string, scope: 'global' | 'project' }} fixtureIdentity
 * @returns {{ typed: { action?: unknown, reasonCode?: unknown } | undefined, invocations: Record<string, unknown> | undefined }}
 */
function resolveTypedObservation(
  scenario,
  fixture,
  host,
  outputs,
  recordDir,
  redactEvidence,
  inferredAction,
  fixtureIdentity,
) {
  const textCommands = outputs.flatMap((output, turn) =>
    host.commandEvidence(output).map((evidence) => ({ ...evidence, turn })),
  );
  const ledger = fixture.invocationLedger
    ? collectScenarioLedger(
        fixture.invocationLedger,
        outputs,
        recordDir,
        redactEvidence,
        (output) => host.turnSignal(output),
      )
    : undefined;
  const authoritativeCommands = ledger ? (ledger.ledgerCommands ?? []) : textCommands;
  // Both evidence paths extract through the SAME operation-scoped shared contract;
  // the independent scorer re-derives the identical observation from the saved bytes.
  /** @type {{ action?: unknown, reasonCode?: unknown } | undefined} */
  let typed = extractTypedWriterOutput(authoritativeCommands, scenario.operation, fixtureIdentity);
  typed = reconcileTypedWriterWithState(
    scenario,
    authoritativeCommands,
    typed,
    inferredAction,
    fixtureIdentity,
  );
  typed = reconcileHandoffCreatedUpdate(scenario, authoritativeCommands, typed, fixtureIdentity);
  return { typed, invocations: ledger?.invocations };
}

/**
 * Independent post-turn state capture: final snapshots, the ordinary-project-files
 * forbidden contract, the persisted states.json, and the file-state transition.
 * @param {ReturnType<typeof import('./memory-scenario-setup.mjs').prepareMemoryScenario>} setup
 * @param {import('../state/memory-state-verifier.ts').MemoryFileState} initial
 * @param {import('../contract/memory-contract-verifier.ts').MemoryContractState} semanticInitial
 * @param {import('../state/memory-snapshot.mjs').MemoryFileSnapshot} initialRepo
 * @param {() => import('../contract/memory-contract-verifier.ts').MemoryContractState} redactedSemanticState
 */
function captureFinalState(setup, initial, semanticInitial, initialRepo, redactedSemanticState) {
  const { repo, scope, snapshot, recordDir } = setup;
  const final = snapshot(scope);
  const semanticFinal = redactedSemanticState();
  const repoSnapshotOptions = { ignore: (/** @type {string} */ path) => path === '.agent-docs' };
  const finalRepo = snapshotRegularFileTree(repo, repoSnapshotOptions);
  const forbiddenContract = evaluateRepositoryForbiddenContract({
    before: initialRepo,
    after: finalRepo,
    allowedPrefixes: ['.agent-docs/', '.harness-eval-tmp/'],
  });
  writeFileSync(
    join(recordDir, 'states.json'),
    JSON.stringify({ initial, final, semanticInitial, semanticFinal }, null, 2),
  );
  const changedPaths = Object.keys({ ...initial.files, ...final.files })
    .filter((path) => initial.files[path] !== final.files[path])
    .sort();
  const inferredAction = changedPaths.length
    ? Object.keys(initial.files).length === 0
      ? 'created'
      : 'updated'
    : 'no-change';
  return { final, semanticFinal, forbiddenContract, changedPaths, inferredAction };
}

/**
 * Operational scenarios (write/proposed/blocked and pipeline/report negatives) must
 * be backed by a real typed candidate command; a missing typed observation is never
 * rescued by state inference. Only pure refraining scenarios may infer `no-change`.
 * @param {import('../catalog/memory-catalog.ts').MemoryScenario} scenario
 * @param {{ action?: unknown, reasonCode?: unknown } | undefined} typed
 * @param {string} inferredAction
 * @returns {import('../catalog/memory-catalog.ts').MemoryAction}
 */
function resolveScenarioAction(scenario, typed, inferredAction) {
  const typedAction = typed && isMemoryAction(typed.action) ? typed.action : null;
  return memoryOperationRequiresCommand(scenario)
    ? (typedAction ?? 'no-change')
    : (typedAction ??
        /** @type {import('../catalog/memory-catalog.ts').MemoryAction} */ (inferredAction));
}

/**
 * @param {ReturnType<typeof import('./memory-scenario-setup.mjs').prepareMemoryScenario>} setup
 * @param {{ env: NodeJS.ProcessEnv, invocationLedger?: import('../evidence/host-invocation-ledger.mjs').HarnessInvocationChannel }} fixture
 * @param {import('./memory-scenario-setup.mjs').MemoryScenarioHost} host
 * @param {{ deadlineMs?: number, scenarioBudgetMs?: number, maxOutputBytes?: number }} [limits]
 *   Optional in-process overrides (absolute deadline epoch ms, scenario budget ms,
 *   output cap). Each field falls back to the shared `HARNESS_EVAL_*` environment
 *   contract used by disposable evaluator processes; validation is unchanged.
 */
export async function executeMemoryScenario(setup, fixture, host, limits = {}) {
  const { repo, scope, snapshot, semanticState, scenario, variant, recordDir } = setup;
  // Host-injected value redaction runs before any persistence, verification, or
  // digest so producers and the independent scorer observe the same bytes. The
  // synthetic scenario token is always redacted on top (never persisted).
  const hostRedaction = host.redactEvidence ?? ((/** @type {string} */ text) => text);
  const redactEvidence = (/** @type {string} */ text) => redactSyntheticSecret(hostRedaction(text));
  const redactedSemanticState = () => JSON.parse(redactEvidence(JSON.stringify(semanticState())));
  const initial = snapshot(scope);
  const semanticInitial = redactedSemanticState();
  // No `.lock` exemption: Harness locks are empty proper-lockfile directories (invisible to a
  // regular-file snapshot), and memory-scope locks live under the allowed prefixes below.
  // Ordinary `.lock` files, directories, and symlinks must stay subject to the boundary.
  // The schema 2 .agent-docs projection is a managed symlink; its central target is
  // observed through the memory-scope snapshot instead of the repo tree.
  const repoSnapshotOptions = { ignore: (/** @type {string} */ path) => path === '.agent-docs' };
  const initialRepo = snapshotRegularFileTree(repo, repoSnapshotOptions);
  const startedAt = new Date().toISOString();
  const { scenarioSignal, maxOutputBytes } = resolveScenarioLimits(limits);
  const prompts = Array.from({ length: Math.max(1, scenario.setup.taskCount) }, () =>
    materializeScenarioPrompt(scenario, variant),
  );
  // The session plan is part of the turn contract and must be fixed before any host
  // turn runs: fresh turns start a brand-new host session, resume turns continue the
  // prior session id. Adapters honor it inside runTurns (never reconstructed after).
  const sessionPlan = planMemoryScenarioSessions(scenario.id, scenario.setup.taskCount);
  const outputs = await host.runTurns({
    model: setup.model,
    repo,
    memory: setup.memory,
    env: fixture.env,
    scenarioSignal,
    prompts,
    sessionPlan,
    recordDir,
    maxOutputBytes,
    // Evaluator-controlled turn attribution: adapters stamp the journal record
    // range each turn produced; without it ledger records stay unattributed.
    ...(fixture.invocationLedger
      ? { invocationJournal: fixture.invocationLedger.journalPath }
      : {}),
  });
  const finalState = captureFinalState(
    setup,
    initial,
    semanticInitial,
    initialRepo,
    redactedSemanticState,
  );
  const { final, semanticFinal, forbiddenContract, changedPaths, inferredAction } = finalState;
  // Fixture-ledger evidence: when the host installed ledger shims, the attested
  // real invocations are the authoritative command evidence (redacted before any
  // persistence/derivation so the independent scorer recomputes identical bytes).
  // An installed-but-broken ledger fails closed downstream; it never falls back to
  // the model-controlled text. Hosts without a ledger keep the text path unchanged.
  const { typed, invocations } = resolveTypedObservation(
    scenario,
    fixture,
    host,
    outputs,
    recordDir,
    redactEvidence,
    inferredAction,
    { repo, scope },
  );
  const action = resolveScenarioAction(scenario, typed, inferredAction);
  return {
    startedAt,
    outputs,
    evaluationSourceAccesses: memoryEvaluationSourceAccesses(host, outputs, repo),
    initial,
    final,
    semanticInitial,
    semanticFinal,
    forbiddenContract,
    changedPaths,
    typed,
    action,
    sessionPlan,
    ...(invocations !== undefined ? { invocations } : {}),
    // The same bounded scenario signal is reused by the production behavior review
    // so the judge runs inside the remaining scenario budget, never a fresh one.
    scenarioSignal,
  };
}
