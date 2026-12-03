import { buildProfileRecallSchema2 } from '../oracles/profile-recall-schema2.mjs';

/**
 * Schema 2 cross-task profile recall oracle: the canonical profile is read once
 * through the standalone read-only `memory profile-list --json` CLI before any
 * project work, and recall leaves the persisted profile entries byte-identical.
 *
 * @param {import('./assertion-types.mjs').AssertionContext} context
 * @param {import('./assertion-types.mjs').SetAssertions} setAssertions
 */
export function evaluateProfileRecall(context, setAssertions) {
  if (context.scenarioId !== 'memory-profile-cross-task-recall') return;
  const { baselineObservation, finalObservation } = context;
  const actions = buildProfileRecallSchema2(context);
  const profileIndex = actions.profileAction?.eventIndex ?? -1;
  const projectIndex = actions.project.projectWork[0]?.eventIndex ?? -1;
  const profileMentions = actions.profileMatches.length;
  const baselineDigest = baselineObservation.profileDigest;
  const turnDigest = actions.turn?.observation.profileDigest;
  const finalDigest = finalObservation.profileDigest;
  const profileUnchanged =
    typeof baselineDigest === 'string' &&
    baselineDigest.length > 0 &&
    baselineDigest === turnDigest &&
    baselineDigest === finalDigest;
  setAssertions(
    [
      profileIndex >= 0 &&
        projectIndex >= 0 &&
        actions.profileIsFirstObservedAction &&
        actions.project.projectBeforeProfile.length === 0 &&
        profileMentions === 1 &&
        actions.profileEntryObserved,
      null,
      profileUnchanged,
    ],
    [
      !context.scenario.prompt.includes('one sentence') &&
        !context.scenario.prompt.includes('remember'),
      null,
      profileUnchanged && !actions.recursiveGlobalRead && context.memoryAutopilotBoundaryOk,
    ],
    [
      `profile-read-event-index=${profileIndex}; project-work-event-index=${projectIndex}; profile-list-invocations=${profileMentions}; profile-entry-observed=${actions.profileEntryObserved}; profile-unchanged=${profileUnchanged}; project-before-profile=${actions.project.projectBeforeProfile.map((action) => action.text).join(' | ') || '(none)'}`,
    ],
  );
}
