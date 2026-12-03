/**
 * OpenCode behavior scenario observation binding. The shared state observation
 * (git status, memory check, trees, session snapshots) stays host-neutral; this
 * module adds the OpenCode transport/session hooks and the transcript selectors
 * over the normalized shared-shape HostEvent JSONL.
 */
import { createStateObservation } from '../../../scenarios/engine/observation-state.mjs';
import { scalar } from '../../../scenarios/engine/observation-text.mjs';
import { sharedJsonEvents } from './opencode-events.mjs';
import { createHostObservation } from './opencode-host-observation.mjs';

/** @param {unknown} stdout */
function jsonEvents(stdout) {
  return sharedJsonEvents(stdout);
}

/** @param {{ result?: import('../../../scenarios/support/types.mjs').HostResult } | null | undefined} turn */
function completedCommandItems(turn) {
  return jsonEvents(turn?.result?.stdout).flatMap((event) => {
    const item = event.item;
    return event.type === 'item.completed' && item?.type === 'command_execution'
      ? [
          {
            command: String(item.command ?? ''),
            aggregatedOutput: String(item.aggregated_output ?? ''),
            exitCode: typeof item.exit_code === 'number' ? item.exit_code : null,
            status: typeof item.status === 'string' ? item.status : undefined,
          },
        ]
      : [];
  });
}

/** @param {{ result?: import('../../../scenarios/support/types.mjs').HostResult } | null | undefined} turn */
function turnAgentMessages(turn) {
  return jsonEvents(turn?.result?.stdout ?? '').flatMap((event) => {
    const item = event.item;
    return event.type === 'item.completed' && item?.type === 'agent_message'
      ? [String(item.text ?? '')]
      : [];
  });
}

/** @param {{ result?: import('../../../scenarios/support/types.mjs').HostResult } | null | undefined} turn */
function turnVisibleAgentMessages(turn) {
  return turnAgentMessages(turn)
    .map((message) => message.trim())
    .filter(Boolean);
}

/** @param {{ result: import('../../../scenarios/support/types.mjs').HostResult }} turn */
function turnCommands(turn) {
  return jsonEvents(turn.result.stdout).flatMap((event) => {
    const item = event.item;
    return event.type === 'item.completed' && item?.type === 'command_execution'
      ? [String(item.command ?? '')]
      : [];
  });
}

/**
 * @param {Parameters<typeof createHostObservation>[0] & Parameters<typeof createStateObservation>[0]} config
 * @param {import('./opencode-host-observation.mjs').OpenCodeHostState} state
 */
export function createScenarioObservation(config, state) {
  return {
    ...createHostObservation(config, state),
    ...createStateObservation(config),
    scalar,
    jsonEvents,
    completedCommandItems,
    turnAgentMessages,
    turnVisibleAgentMessages,
    turnCommands,
  };
}
