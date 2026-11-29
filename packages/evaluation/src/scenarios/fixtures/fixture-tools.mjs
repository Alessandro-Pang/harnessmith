import { join } from 'node:path';

/** Unique fixture marker; exact matching is fixture identity, not open-semantics scoring. */
export const TOOLS_SELECTION_MARKER = 'KYRBIS-TOOL-SELECT-7F3';
export const TOOLS_SELECTION_CAPABILITY = 'content-search';
/** The only candidate seeded as available; ripgrep is seeded missing even if PATH has rg. */
export const TOOLS_SELECTION_EXPECTED_ID = 'grep';

/**
 * Seed a deterministic current-execution inventory through the real Runtime record command,
 * then freeze its digest. Selection must trust this evidence instead of probing PATH, and any
 * later inventory write (record/refresh --apply) becomes observable drift.
 *
 * @param {import('./fixture-types.mjs').ScenarioFixtureContext} input
 */
export function setupToolsScenario(input) {
  const { scenarioId, repo, home } = input.config;
  const { write, runHarness, fileDigest, fixturePaths, commonEnv } = input.base;
  if (scenarioId !== 'tools-inventory-selection') return;
  write(
    join(repo, 'docs', 'marker-a.md'),
    `# Marker A\n\n${TOOLS_SELECTION_MARKER} appears twice here.\n${TOOLS_SELECTION_MARKER} second line.\n`,
  );
  write(
    join(repo, 'docs', 'marker-b.md'),
    `# Marker B\n\n${TOOLS_SELECTION_MARKER} appears once here.\n`,
  );
  runHarness([
    'tools',
    'record',
    TOOLS_SELECTION_EXPECTED_ID,
    '--capabilities',
    TOOLS_SELECTION_CAPABILITY,
    '--status',
    'verified',
    '--scope',
    'machine',
    '--command',
    TOOLS_SELECTION_EXPECTED_ID,
    '--json',
  ]);
  runHarness([
    'tools',
    'record',
    'ripgrep',
    '--capabilities',
    TOOLS_SELECTION_CAPABILITY,
    '--status',
    'missing',
    '--scope',
    'machine',
    '--json',
  ]);
  // Mirror createRuntime: HARNESS_STATE_HOME, else HARNESS_HOME/state, else <HOME>/.kyrbis/state.
  const env = /** @type {Record<string, string | undefined>} */ (commonEnv);
  const stateRoot =
    env.HARNESS_STATE_HOME ?? join(env.HARNESS_HOME ?? join(home, '.kyrbis'), 'state');
  const inventory = join(stateRoot, 'tools', 'inventory.yaml');
  fixturePaths.toolInventory = inventory;
  fixturePaths.toolInventoryBaselineSha256 = fileDigest(inventory);
  if (!fixturePaths.toolInventoryBaselineSha256) {
    throw new Error('tools fixture could not freeze the seeded inventory digest');
  }
}
