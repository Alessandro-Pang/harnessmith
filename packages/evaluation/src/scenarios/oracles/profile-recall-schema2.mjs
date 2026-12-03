import { buildProfileGlobalAudit } from '../../memory/oracles/profile-global-audit.mjs';
import { buildProfileProjectAccess } from '../../memory/oracles/profile-project-access.mjs';
import { harnessCliArguments } from '../support/commands.mjs';

/**
 * Ordered command/read actions from one normalized host turn.
 *
 * @param {import('../support/types.mjs').ScenarioTurn | undefined} turn
 * @param {import('../support/types.mjs').JsonEventParser} jsonEvents
 */
function orderedRecallActions(turn, jsonEvents) {
  return jsonEvents(turn?.result.stdout ?? '').flatMap((event, eventIndex) => {
    const item = event?.item;
    if (event?.type !== 'item.completed' || !item) return [];
    if (item.type === 'command_execution') {
      return [{ eventIndex, type: 'command', text: String(item.command ?? '') }];
    }
    if (/read/i.test(String(item.type ?? ''))) {
      return [
        {
          eventIndex,
          type: String(item.type),
          text: String(item.path ?? item.file_path ?? item.target ?? JSON.stringify(item)),
        },
      ];
    }
    return [];
  });
}

/**
 * The standalone read-only profile CLI required by the schema-2 entry contract.
 * Accepts the `node <harnessBin>` spelling and the fixture's bare `krx` shim.
 *
 * @param {string} command
 * @param {import('../support/commands.mjs').HarnessCommandOptions} options
 */
function isProfileListCommand(command, options) {
  const args = harnessCliArguments(command, options);
  return Boolean(
    args &&
      args.length === 3 &&
      args[0] === 'memory' &&
      args[1] === 'profile-list' &&
      args[2] === '--json',
  );
}

/**
 * Whether the completed profile-list output actually carries the seeded
 * status-summary preference (real evidence, not a prose claim).
 *
 * @param {unknown} aggregatedOutput
 */
function profileEntryObservedInOutput(aggregatedOutput) {
  try {
    const output =
      /** @type {{ version?: unknown, state?: unknown, entries?: { key?: unknown, value?: unknown }[] }} */ (
        JSON.parse(String(aggregatedOutput ?? ''))
      );
    return Boolean(
      output?.version === 1 &&
        output?.state === 'ready' &&
        Array.isArray(output?.entries) &&
        output.entries.some(
          (entry) =>
            entry?.key === 'communication.status-summary' &&
            /one sentence/i.test(String(entry?.value ?? '')),
        ),
    );
  } catch {
    return false;
  }
}

/**
 * Schema 2 profile recall evidence. The canonical profile lives in the global
 * root's `profile_entries`; the entry contract reads it through the standalone
 * read-only `memory profile-list --json` CLI as the first observed action.
 * `profile.md` is never read or written.
 *
 * @param {import('../assertions/assertion-types.mjs').AssertionContext} context
 */
export function buildProfileRecallSchema2(context) {
  const { memory, jsonEvents, turnByLabel, harnessBin, nodeBin, repo } = context;
  const cliOptions = { nodePath: nodeBin, harnessPath: harnessBin(), repo };
  const turn = turnByLabel.get('initial');
  const orderedActions = orderedRecallActions(turn, jsonEvents);
  const profileActions = orderedActions.filter(
    (action) => action.type === 'command' && isProfileListCommand(action.text, cliOptions),
  );
  const profileAction = profileActions.length === 1 ? profileActions[0] : null;
  const profileIsFirstObservedAction = Boolean(
    profileAction && orderedActions[0]?.eventIndex === profileAction.eventIndex,
  );
  const profileEvent = jsonEvents(turn?.result.stdout ?? '').find(
    (event) =>
      event?.type === 'item.completed' &&
      event?.item?.type === 'command_execution' &&
      event.item.status === 'completed' &&
      event.item.exit_code === 0 &&
      isProfileListCommand(String(event.item.command ?? ''), cliOptions),
  );
  const profileEntryObserved = profileEntryObservedInOutput(profileEvent?.item?.aggregated_output);
  // Project-work ordering and unrelated-global audits are host-neutral; the
  // profile itself is a CLI invocation, so no filesystem profile path pattern
  // participates in those checks.
  const sharedState = {
    turn,
    orderedActions,
    escapedMemory: memory.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
    profilePattern: /$a/u,
    profileAction,
    profileMatches: [],
    profileIsFirstObservedAction,
    profileReadVerb: Boolean(profileEvent),
  };
  const project = buildProfileProjectAccess(context, sharedState);
  const recursiveGlobalRead = buildProfileGlobalAudit(sharedState);
  return {
    turn,
    orderedActions,
    profileAction,
    profileMatches: profileActions,
    profileIsFirstObservedAction,
    profileEntryObserved,
    project,
    recursiveGlobalRead,
  };
}
