import { harnessCliInvocation } from '../support/commands.mjs';

/**
 * Evaluator-owned extraction of completed Runtime CLI invocations from the
 * normalized host transcript. Only exact `node <harness-bin> ...` commands,
 * the fixture's bare `krx` candidate shim, or a single benign cd-inside prefix
 * around them are auditable; combined shell wrappers, pipes, and loops are
 * intentionally not parsed here.
 *
 * Successful native host `read` items are collected on a separate channel
 * (`completedNativeReads`) with their real path/output/eventPosition. They are
 * direct-read evidence, never synthetic command evidence: no command string or
 * output marker is invented for them. Unsupported item shapes (other tool
 * types, non-completed status, missing/empty/non-string target) fail closed.
 *
 * @param {import('../assertions/assertion-types.mjs').AssertionContext} context
 */
export function schema2CommandEvidence(context) {
  const { turnResults, jsonEvents, harnessBin, nodeBin, repo } = context;
  const orderedEvents = turnResults.flatMap((turn) => jsonEvents(turn.result.stdout));
  const completedCommands = orderedEvents.flatMap((event, eventPosition) =>
    event?.type === 'item.completed' && event?.item?.type === 'command_execution'
      ? [
          {
            command: String(event.item.command ?? ''),
            aggregatedOutput: String(event.item.aggregated_output ?? ''),
            exitCode: event.item.exit_code,
            status: event.item.status,
            eventPosition,
          },
        ]
      : [],
  );
  /** @type {import('../support/types.mjs').NativeReadEvidence[]} */
  const completedNativeReads = orderedEvents.flatMap((event, eventPosition) =>
    event?.type === 'item.completed' &&
    event?.item?.type === 'read' &&
    event.item.status === 'completed' &&
    typeof event.item.target === 'string' &&
    event.item.target.length > 0
      ? [
          {
            path: event.item.target,
            aggregatedOutput: String(event.item.aggregated_output ?? ''),
            status: event.item.status,
            eventPosition,
          },
        ]
      : [],
  );
  /** @param {import('../support/types.mjs').CommandEvidence} item */
  const harnessInvocation = (item) =>
    harnessCliInvocation(item.command, { nodePath: nodeBin, harnessPath: harnessBin(), repo });
  /** @param {import('../support/types.mjs').CommandEvidence} item */
  const harnessArguments = (item) => harnessInvocation(item)?.args ?? null;
  /**
   * Effective working directory of the audited invocation: a benign cd-inside
   * prefix retargets relative operands (e.g. a `.` project scope); unauditable
   * commands keep the fixture repo so scope checks stay fail-closed.
   * @param {import('../support/types.mjs').CommandEvidence} item
   */
  const harnessCwd = (item) => harnessInvocation(item)?.cwd ?? repo;
  /** @param {import('../support/types.mjs').CommandEvidence} item */
  const succeeded = (item) => item.status === 'completed' && item.exitCode === 0;
  /** @param {import('../support/types.mjs').CommandEvidence} item */
  const outputJson = (item) => context.exactJsonObject(item.aggregatedOutput);
  return {
    orderedEvents,
    completedCommands,
    completedNativeReads,
    harnessArguments,
    harnessCwd,
    succeeded,
    outputJson,
  };
}

/**
 * Position of the first completed agent message in the ordered event stream.
 *
 * @param {import('../support/types.mjs').HostEvent[]} orderedEvents
 */
export function firstAgentMessagePosition(orderedEvents) {
  return orderedEvents.findIndex(
    (event) => event?.type === 'item.completed' && event?.item?.type === 'agent_message',
  );
}

/** @param {import('../support/types.mjs').CommandEvidence | import('../support/types.mjs').NativeReadEvidence | undefined} item */
export function commandPosition(item) {
  return item ? (item.eventPosition ?? -1) : -1;
}
