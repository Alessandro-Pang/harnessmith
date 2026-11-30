import type { ReasoningHostRuntime } from '../../../reasoning/reasoning-run.js';
import { executeMemoryHostTurn } from '../memory/memory-host-runtime.js';
import { buildReasoningResult } from './reasoning-observer.js';
import { prepareReasoningFixture } from './reasoning-setup.js';

/** Codex binding for the host-neutral reasoning flow: fixture, host turn, observation. */
export const codexReasoningRuntime: ReasoningHostRuntime = {
  prepareFixture: prepareReasoningFixture,
  executeTurn: executeMemoryHostTurn,
  buildResult: buildReasoningResult,
};
