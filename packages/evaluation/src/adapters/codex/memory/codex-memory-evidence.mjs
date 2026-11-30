/**
 * Codex typed-writer extraction (adapter-side concern). Parses the candidate
 * Harness CLI's typed Memory writer results out of Codex JSONL command events;
 * the final reply alone can never establish persistence.
 */
import { isMemoryAction } from '../../../memory/catalog/memory-catalog.ts';
import { jsonEvents } from '../transport/codex-transcript.mjs';

/** @param {unknown} text */
function jsonObjects(text) {
  const source = String(text).trim();
  if (!source) return [];
  try {
    const value = JSON.parse(source);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? [/** @type {import('../../../scenarios/support/types.mjs').MemoryPayloadOutput} */ (value)]
      : [];
  } catch {
    return source.split(/\r?\n/u).flatMap((line) => {
      try {
        const value = JSON.parse(line);
        return value && typeof value === 'object' && !Array.isArray(value)
          ? [
              /** @type {import('../../../scenarios/support/types.mjs').MemoryPayloadOutput} */ (
                value
              ),
            ]
          : [];
      } catch {
        return [];
      }
    });
  }
}

/** @param {import('./codex-memory-host.mjs').CodexMemoryHostOutput[]} outputs */
export function lastTypedMemoryOutput(outputs) {
  const commandOutputs = outputs.flatMap((output) =>
    jsonEvents(output.stdout).flatMap((event) =>
      event.type === 'item.completed' && event.item?.type === 'command_execution'
        ? [String(event.item.aggregated_output ?? '')]
        : [],
    ),
  );
  return commandOutputs
    .flatMap(jsonObjects)
    .filter((value) => isMemoryAction(value.action))
    .at(-1);
}

/**
 * Host-neutral command evidence from Codex `item.completed` command_execution
 * events (command/aggregated_output/status/exit_code). Feeds the shared status
 * report oracle; the typed-writer extraction above keeps its own semantics.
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
