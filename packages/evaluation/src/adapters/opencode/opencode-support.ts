/**
 * OpenCode executable-case declaration for the shared support matrix.
 *
 * The adapter binds every family to the same shared scenario/oracle pipelines
 * (behavior engine, Memory pipeline, reasoning flow); this declaration only
 * marks cases whose whole chain is sound today. Everything else stays
 * suite-owned `evaluator-inconclusive`, never a passing or behavior-failed cell:
 *
 * All three families use the same shared scenario/oracle pipelines. Multi-turn
 * behavior uses the host-neutral session contract (fresh first turn, resumed
 * `--session` follow-ups), Memory uses the schema-2 catalog/oracles, and
 * Reasoning uses the shared `ReasoningHostRuntime`. Unknown future families
 * remain fail-closed until explicitly bound.
 *
 * Forced-compaction instrumentation needs host input-token usage plus runtime
 * config overrides; the OpenCode `run` contract exposes neither. Cases that
 * require that instrumentation stay explicitly evaluator-inconclusive here
 * instead of silently skipping it mid-scenario.
 */
import type { EvaluationCase } from '../../suites/registry/eval-suite-registry.js';

/** Behavior scenarios whose verdict depends on forced-compaction instrumentation. */
const forcedCompactionBehaviorCases = new Set(['memory-autopilot-unprompted']);

/** True for every currently bound registry case; unknown families fail closed. */
export function isOpenCodeSupportedCase(entry: EvaluationCase): boolean {
  if (!['behavior', 'memory', 'reasoning'].includes(entry.family)) return false;
  return !(entry.family === 'behavior' && forcedCompactionBehaviorCases.has(entry.sourceId));
}
