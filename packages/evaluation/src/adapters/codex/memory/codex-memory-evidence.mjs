/**
 * Codex typed-writer extraction (adapter-side concern). Normalizes Codex JSONL
 * command events into the shared host-neutral command evidence and delegates to
 * the shared fail-closed extraction, so Codex observes the same schema-2 capture
 * `candidates[].outcome` and validated `curate --apply` results as Claude Code and
 * OpenCode. The final reply alone can never establish persistence.
 */
import { extractTypedWriterOutput } from '../../../memory/evidence/host-evidence.mjs';
import { visibleAgentMessages } from '../transport/codex-jsonl.mjs';
import { jsonEvents } from '../transport/codex-transcript.mjs';

/** @param {import('./codex-memory-host.mjs').CodexMemoryHostOutput[]} outputs */
export function lastTypedMemoryOutput(outputs) {
  return extractTypedWriterOutput(outputs.flatMap((output) => codexCommandEvidence(output)));
}

/**
 * Normalize the turn's final reply: the last non-empty completed `agent_message`
 * of a completed turn. An incomplete turn exposes no reply (null), so the recall
 * behavior gate stays inconclusive rather than judging partial output.
 * @param {import('./codex-memory-host.mjs').CodexMemoryHostOutput} output
 * @returns {string | null}
 */
export function codexMemoryTurnReply(output) {
  if (output.completion?.completed !== true) return null;
  return visibleAgentMessages(output.stdout).at(-1) ?? null;
}

/**
 * Host-neutral command evidence from Codex `item.completed` command_execution
 * events (command/aggregated_output/status/exit_code). Feeds the shared status
 * report oracle and the shared typed-writer extraction above.
 * @param {import('./codex-memory-host.mjs').CodexMemoryHostOutput} output
 * @returns {import('../../../memory/evidence/host-evidence.mjs').HostCommandEvidence[]}
 */
export function codexCommandEvidence(output) {
  const turnCompleted = output.completion?.completed === true;
  return jsonEvents(output.stdout).flatMap((event) =>
    event.type === 'item.completed' && event.item?.type === 'command_execution'
      ? [
          {
            command: String(event.item.command ?? ''),
            output: String(event.item.aggregated_output ?? ''),
            turnCompleted,
            toolCompleted: event.item.status === 'completed',
            exitCode: typeof event.item.exit_code === 'number' ? event.item.exit_code : null,
          },
        ]
      : [],
  );
}
