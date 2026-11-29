import { createStateObservation } from '../../scenarios/engine/observation-state.mjs';
import { scalar } from '../../scenarios/engine/observation-text.mjs';
import { createHostObservation } from './codex-host-observation.mjs';
import {
  completedCommandItems,
  jsonEvents,
  turnAgentMessages,
  turnCommands,
  turnVisibleAgentMessages,
} from './codex-transcript.mjs';

/** @param {Parameters<typeof createHostObservation>[0] & Parameters<typeof createStateObservation>[0]} config */
export function createScenarioObservation(config) {
  return {
    ...createHostObservation(config),
    ...createStateObservation(config),
    scalar,
    jsonEvents,
    completedCommandItems,
    turnAgentMessages,
    turnVisibleAgentMessages,
    turnCommands,
  };
}
