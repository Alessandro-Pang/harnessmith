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
 * Known Phase-0 drift keeps other active scenarios out of Core until the shared
 * catalog/fixture/oracle contracts are repaired (design §2.3); they remain in the
 * full registry as suite-owned `evaluator-inconclusive`, never as passing cells:
 * - profile-create/update/forget scenarios and every `globalMemory: seeded` fixture
 *   use `communication.review-format`, which the runtime dimension registry rejects
 *   (`packages/krx/src/lib/memory/profile/dimension-registry.ts`);
 * - capture-based expectations (`created`/`proposed`/`unchanged`) collide with the
 *   schema-2 capture report shape (`candidates[].outcome`) and with event persistence
 *   during read-only turns;
 * - schema-2 lifecycle updates (close/archive/supersede/handoff) persist status and
 *   relations in SQLite without rewriting the Markdown bodies the shared state
 *   oracle reads, so no write-path transition is independently observable today;
 * - report-only trigger checks miss quoted frontmatter;
 * - `reconcile-profile` surfaces blocked results as CLI errors, not typed actions.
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
