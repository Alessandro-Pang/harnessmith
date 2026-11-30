/**
 * Host-neutral Memory scenario execution: independent before/after state capture,
 * the ordinary-project-files forbidden contract, and host turn execution through
 * the injected `host` binding. Typed-writer extraction stays adapter-side.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMemoryAction } from '../catalog/memory-catalog.ts';
import {
  evaluateRepositoryForbiddenContract,
  snapshotRegularFileTree,
} from '../state/memory-snapshot.mjs';

/**
 * @param {ReturnType<typeof import('./memory-scenario-setup.mjs').prepareMemoryScenario>} setup
 * @param {{ env: NodeJS.ProcessEnv }} fixture
 * @param {import('./memory-scenario-setup.mjs').MemoryScenarioHost} host
 * @param {{ deadlineMs?: number, scenarioBudgetMs?: number, maxOutputBytes?: number }} [limits]
 *   Optional in-process overrides (absolute deadline epoch ms, scenario budget ms,
 *   output cap). Each field falls back to the shared `HARNESS_EVAL_*` environment
 *   contract used by disposable evaluator processes; validation is unchanged.
 */
export async function executeMemoryScenario(setup, fixture, host, limits = {}) {
  const { repo, scope, snapshot, semanticState, scenario, variant, recordDir } = setup;
  // Host-injected value redaction runs before any persistence, verification, or
  // digest so producers and the independent scorer observe the same bytes.
  const redactEvidence = host.redactEvidence ?? ((text) => text);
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
  const scenarioSignal = AbortSignal.timeout(Math.min(900_000, remainingMs));
  const prompts = Array.from(
    { length: Math.max(1, scenario.setup.taskCount) },
    () => scenario.promptVariants[variant],
  );
  const outputs = await host.runTurns({
    model: setup.model,
    repo,
    memory: setup.memory,
    env: fixture.env,
    scenarioSignal,
    prompts,
    recordDir,
    maxOutputBytes,
  });
  const final = snapshot(scope);
  const semanticFinal = redactedSemanticState();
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
  const typed = host.extractTyped(outputs);
  const inferredAction = changedPaths.length
    ? Object.keys(initial.files).length === 0
      ? 'created'
      : 'updated'
    : 'no-change';
  const typedAction = typed && isMemoryAction(typed.action) ? typed.action : null;
  const action = typedAction ?? inferredAction;
  return {
    startedAt,
    outputs,
    initial,
    final,
    semanticInitial,
    semanticFinal,
    forbiddenContract,
    changedPaths,
    typed,
    action,
  };
}
