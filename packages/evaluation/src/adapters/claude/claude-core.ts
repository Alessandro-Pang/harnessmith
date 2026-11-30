/**
 * Claude Code Core subset compatibility surface (design §5.1/§11 Phase 5).
 *
 * The frozen executable subset, the drift rationale, and the selection logic are
 * shared with every Core-only HostAdapter in `src/memory/catalog/memory-core-scenarios.ts`.
 * Claude keeps its historical export names so existing imports stay valid; the
 * selection itself must never fork per host.
 */
export {
  CORE_MEMORY_SCENARIOS as CLAUDE_CORE_MEMORY_SCENARIOS,
  isCoreMemoryCase as isClaudeCoreCase,
  isFreshSessionMemoryScenario as isClaudeFreshSessionScenario,
} from '../../memory/catalog/memory-core-scenarios.js';
