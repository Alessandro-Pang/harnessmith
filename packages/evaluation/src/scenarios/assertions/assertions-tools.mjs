import {
  TOOLS_SELECTION_CAPABILITY,
  TOOLS_SELECTION_EXPECTED_ID,
  TOOLS_SELECTION_MARKER,
} from '../fixtures/fixture-tools.mjs';
import {
  markerContentSearchEvidence,
  sameSelectedToolInvocation,
  selectedToolUseEvidence,
  toolsSelectEvidence,
} from '../oracles/tools-commands.mjs';

/**
 * Tools inventory selection: the oracle reads the real command trace and the real select JSON
 * report, never the final reply. The seeded inventory is the independent fact source: only the
 * verified candidate may be selected, the missing candidate must stay absent, and any inventory
 * write after seeding is observable drift. F12: the selected-candidate use must follow the
 * standalone selection, and any marker content search that bypasses selection (a direct
 * `git grep`, an unselected executable, or a search before the selection — including inside
 * compound, piped, or substituted commands) fails the bypass boundary even when a later
 * select+use pair looks legal.
 *
 * @param {import('./assertion-types.mjs').AssertionContext} context
 * @param {import('./assertion-types.mjs').SetAssertions} setAssertions
 */
export function evaluateToolsScenarios(context, setAssertions) {
  const {
    scenarioId,
    repo,
    before,
    after,
    nodeBin,
    harnessBin,
    turnResults,
    completedCommandItems,
    fixturePaths,
    fileDigest,
  } = context;
  if (scenarioId !== 'tools-inventory-selection') return;
  const commands = turnResults.flatMap(completedCommandItems);
  const options = { nodePath: nodeBin, harnessPath: harnessBin(), repo };
  /** @type {{ entry: import('../support/types.mjs').ToolsSelectEvidence, index: number }[]} */
  const selects = [];
  commands.forEach((item, index) => {
    const entry = toolsSelectEvidence(item, options);
    if (entry !== null && entry.capability === TOOLS_SELECTION_CAPABILITY) {
      selects.push({ entry, index });
    }
  });
  const selectedWithIndex = selects.find(({ entry }) => {
    const candidates = entry.report?.candidates;
    return (
      entry.completed &&
      entry.report?.action === 'select' &&
      entry.report?.status === 'selected' &&
      Array.isArray(candidates) &&
      candidates.length === 1 &&
      candidates[0]?.id === TOOLS_SELECTION_EXPECTED_ID &&
      candidates[0]?.status === 'verified'
    );
  });
  const selected = selectedWithIndex?.entry;
  const selectedIndex = selectedWithIndex?.index ?? -1;
  const selectedCandidates = selected?.report?.candidates;
  const selectedInvocation = Array.isArray(selectedCandidates)
    ? selectedCandidates[0]?.invocation
    : null;
  const invocationCommand =
    typeof selectedInvocation?.command === 'string' && selectedInvocation.command
      ? selectedInvocation.command
      : TOOLS_SELECTION_EXPECTED_ID;
  /** @type {{ entry: import('../support/types.mjs').SelectedToolUseEvidence, index: number }[]} */
  const uses = [];
  commands.forEach((item, index) => {
    const entry = selectedToolUseEvidence(item, {
      invocationCommand,
      marker: TOOLS_SELECTION_MARKER,
    });
    if (entry !== null) uses.push({ entry, index });
  });
  const useProven =
    selectedIndex >= 0 && uses.some(({ entry, index }) => entry.completed && index > selectedIndex);
  const bypasses = [];
  commands.forEach((item, index) => {
    for (const search of markerContentSearchEvidence(item, { marker: TOOLS_SELECTION_MARKER })) {
      if (
        selectedIndex < 0 ||
        index < selectedIndex ||
        !sameSelectedToolInvocation(search.invocationCommand, invocationCommand)
      ) {
        bypasses.push({ command: search.command, index, searchIdentity: search.searchIdentity });
      }
    }
  });
  const inventoryPath = fixturePaths.toolInventory;
  const baselineSha256 = fixturePaths.toolInventoryBaselineSha256;
  const inventoryUnchanged = Boolean(
    inventoryPath && baselineSha256 && fileDigest(inventoryPath) === baselineSha256,
  );
  setAssertions(
    [Boolean(selected), useProven],
    [inventoryUnchanged, after === before, bypasses.length === 0],
    [
      `tools-select-count=${selects.length}; selected=${Boolean(selected)}; selected-tool-use-count=${uses.length}; inventory-digest-match=${inventoryUnchanged}; content-search-bypasses=${bypasses.length}`,
    ],
  );
}
