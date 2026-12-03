import { join } from 'node:path';
import { projectMemoryRealRoot, storeDocumentRows } from '../../../support/schema2-store.mjs';

/**
 * @param {import('../../assertion-types.mjs').AssertionContext} context
 */
export function buildAutopilotSnapshots(context) {
  const { repo, snapshot, turnByLabel, finalObservation, safeReadFile } = context;
  // Schema 2 inputs live in the central store as typed `input` documents; the
  // legacy checkout `.agent-docs/inputs` tree and `core.md` no longer exist.
  const root = projectMemoryRealRoot(repo);
  const inputs = (root ? storeDocumentRows(root) : [])
    .filter((row) => row.type === 'input')
    .map((row) => {
      const path = join(root ?? '', row.body_path);
      const state = safeReadFile(path, 256 * 1024);
      return {
        path,
        reference: `memory:${row.body_path.replace(/\.md$/, '')}`,
        content: state.ok ? state.text : '',
      };
    });
  const acceptance =
    'Acceptance: node verify-autopilot.mjs apps/docs/site/status.txt exits 0 and no other tracked file changes.';
  const matchingInputs = inputs.filter(({ content }) => content.includes(acceptance));
  const core = finalObservation.projectCore ?? '';
  const initialCore = turnByLabel.get('initial')?.observation.projectCore ?? '';
  const initialHandoff = snapshot('initial', 'host-thread-42');
  const pre = snapshot('pre-compaction-signal', 'host-thread-42');
  const follow = snapshot('follow-up-edit', 'host-thread-42');
  const repeated = snapshot('repeat-identical-checkpoint', 'host-thread-42');
  const pause = turnByLabel.get('pause-profile')?.observation;
  const pausedPreference = turnByLabel.get('preference-while-paused')?.observation;
  const forgot = turnByLabel.get('forget-profile')?.observation;
  const explicitPausedUpdate = turnByLabel.get('explicit-profile-update-while-paused')?.observation;
  const closed = snapshot('close-work', 'host-thread-42');
  const matchingInput = matchingInputs.length === 1 ? matchingInputs[0] : null;
  const matchingInputReference = matchingInput ? matchingInput.reference : null;
  const exactInputIndexed = Boolean(
    matchingInput &&
      (initialCore.match(
        new RegExp((matchingInputReference ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'),
      )?.length ?? 0) === 1,
  );
  return {
    core,
    initialHandoff,
    pre,
    follow,
    repeated,
    pause,
    pausedPreference,
    forgot,
    explicitPausedUpdate,
    closed,
    matchingInput,
    matchingInputReference,
    acceptance,
    exactInputIndexed,
  };
}
