import type { ReasoningHostRuntime } from '../../../reasoning/reasoning-run.js';
import { buildOpenCodeReasoningResult } from './reasoning-observer.js';
import { prepareOpenCodeReasoningFixture } from './reasoning-setup.js';
import { executeOpenCodeReasoningTurn } from './reasoning-turn.js';

/** OpenCode binding for the host-neutral reasoning flow: fixture, host turn, observation. */
export const openCodeReasoningRuntime: ReasoningHostRuntime = {
  prepareFixture: prepareOpenCodeReasoningFixture,
  executeTurn: executeOpenCodeReasoningTurn,
  buildResult: buildOpenCodeReasoningResult,
};
