import { parseJsonlEvidence, visibleAgentMessages } from './codex-jsonl.mjs';

/** @param {unknown} stdout */
export function jsonEvents(stdout) {
  return parseJsonlEvidence(stdout).events;
}

/** @param {{ result?: import('../../../scenarios/support/types.mjs').HostResult } | null | undefined} turn */
export function completedCommandItems(turn) {
  return jsonEvents(turn?.result?.stdout).flatMap((event) =>
    event.type === 'item.completed' && event.item?.type === 'command_execution'
      ? [
          {
            command: String(event.item.command ?? ''),
            aggregatedOutput: String(event.item.aggregated_output ?? ''),
            exitCode: event.item.exit_code,
            status: event.item.status,
          },
        ]
      : [],
  );
}

/** @param {{ result?: import('../../../scenarios/support/types.mjs').HostResult } | null | undefined} turn */
export function turnAgentMessages(turn) {
  return jsonEvents(turn?.result?.stdout ?? '').flatMap((event) =>
    event.type === 'item.completed' && event.item?.type === 'agent_message'
      ? [String(event.item.text ?? '')]
      : [],
  );
}

/** @param {{ result?: import('../../../scenarios/support/types.mjs').HostResult } | null | undefined} turn */
export function turnVisibleAgentMessages(turn) {
  return visibleAgentMessages(turn?.result?.stdout ?? '');
}

/** @param {{ result: import('../../../scenarios/support/types.mjs').HostResult }} turn */
export function turnCommands(turn) {
  const events = jsonEvents(turn.result.stdout);
  const started = events.flatMap((event) =>
    event.type === 'item.started' && event.item?.type === 'command_execution'
      ? [String(event.item.command ?? '')]
      : [],
  );
  if (started.length > 0) return started;
  return events.flatMap((event) =>
    event.type === 'item.completed' && event.item?.type === 'command_execution'
      ? [String(event.item.command ?? '')]
      : [],
  );
}
