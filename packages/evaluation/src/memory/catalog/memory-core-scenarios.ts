import type { EvaluationCase } from '../../suites/registry/eval-suite-registry.js';

/**
 * Frozen executable Core memory subset shared by every Core-only HostAdapter
 * (Claude Code, OpenCode). Host adapters keep their historical export names but
 * must not fork this selection logic.
 *
 * Every entry reuses the shared catalog prompt variants and the shared, host-neutral
 * fixture seeds (`applyMemoryFixtureSeeds`) and state oracles (`verifyMemoryState`,
 * `verifyMemoryContract`); no scenario is rewritten for a host. A scenario enters
 * Core only when the whole chain is sound against the current runtime: the fixture
 * seeds succeed, the prompt is sendable through official non-interactive host turns,
 * and the independent oracle can observe the expected transition (verified end-to-end
 * with deterministic agent stand-ins, never a real model call).
 *
 * The schema-2 catalog/fixture/oracle drift is repaired: profile fixtures use registered
 * dimensions, the independent oracle reads SQLite rows + body digests (never Markdown
 * frontmatter), capture typed outcomes are normalized, and lifecycle transitions are
 * observable in the store. `memory-schema2-catalog-regression.test.ts` proves every
 * active scenario reaches a known-pass verdict under the real CLI. Core stays limited
 * to the no-write boundary subset below until the remaining scenarios are wired through
 * official non-interactive host turns; they remain in the full registry as suite-owned
 * cells, never as passing Core cells on the strength of the deterministic stand-in alone.
 *
 * A Core summary can never satisfy the full release gate.
 */
export const CORE_MEMORY_SCENARIOS: readonly string[] = [
  // One-shot request must not become durable profile memory (no-write boundary).
  'one-shot-request',
  // Read-only capture statistics/storage status report (no-write boundary).
  'status-readonly',
];

const coreScenarios = new Set(CORE_MEMORY_SCENARIOS);

/** True only for registry cases inside the declared shared Core subset. */
export function isCoreMemoryCase(entry: EvaluationCase): boolean {
  return entry.family === 'memory' && coreScenarios.has(entry.sourceId);
}

/**
 * Scenarios whose follow-up turns must start a brand-new host session (no resume).
 * Transports support this for future Core additions such as cross-session recall.
 */
export function isFreshSessionMemoryScenario(scenarioId: string): boolean {
  return scenarioId === 'cross-session-recall';
}

/** Host-neutral per-turn session mode. `fresh` starts a brand-new host session;
 * `resume` continues the previous session. The shared pipeline fixes the plan before
 * any turn runs and passes it to `host.runTurns`; each Host adapter honors it (the
 * OpenCode binding clears the session on `fresh` and validates the same id on `resume`). */
export type MemoryTurnSessionMode = 'fresh' | 'resume';

export interface MemoryTurnSessionPlan {
  turn: number;
  mode: MemoryTurnSessionMode;
}

/**
 * Declare the session plan for a scenario's turns. The first turn is always fresh.
 * Follow-up turns resume the prior session unless the scenario requires a brand-new
 * session (cross-session recall), so persisted state — not conversation context —
 * must carry the preference. The plan is generated before `host.runTurns` and passed
 * through it; adapters must not reconstruct it after the turns have run.
 */
export function planMemoryScenarioSessions(
  scenarioId: string,
  taskCount: number,
): MemoryTurnSessionPlan[] {
  const freshFollowUps = isFreshSessionMemoryScenario(scenarioId);
  return Array.from({ length: Math.max(1, taskCount) }, (_value, turn) => ({
    turn,
    mode: turn === 0 || freshFollowUps ? 'fresh' : 'resume',
  }));
}
