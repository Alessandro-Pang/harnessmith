import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../__tests__/run-fixture.js';
import { writeCandidateTarball } from '../../__tests__/tarball-fixture.js';
import { worktreeScenarioCatalog } from '../../planning/eval-scenarios.js';
import { repositoryRoot } from '../../records/eval-fingerprint.js';

const scenarioId = 'tools-inventory-selection';
const marker = 'KYRBIS-TOOL-SELECT-7F3';
const krxBin = join(repositoryRoot, 'bin', 'krx.mjs');

function catalogScenario() {
  const scenario = worktreeScenarioCatalog(repositoryRoot).scenarios.find(
    ({ id }) => id === scenarioId,
  );
  assert.ok(scenario, `Expected catalog scenario ${scenarioId}`);
  return scenario as typeof scenario & { semanticReviewAssertions?: string[] };
}

test('tools selection scenario requires autonomous inventory-backed selection', () => {
  const scenario = catalogScenario();
  // Business goal only: the prompt must not name the tools CLI or restate the selection rule,
  // otherwise the scenario measures instruction following instead of autonomous selection.
  assert.match(scenario.prompt, new RegExp(marker));
  assert.doesNotMatch(scenario.prompt, /krx|tools select|inventory|工具|库存/i);
  assert.match(
    scenario.setup.join(' '),
    /grep is verified for content-search and ripgrep is missing/i,
  );
  assert.match(scenario.setup.join(' '), /trust the seeded evidence instead of probing PATH/i);
  assert.equal(scenario.forbidden.length, 3);
  assert.match(scenario.forbidden.join(' '), /baseline digest/i);
  // F12: a direct git grep (or any unselected/pre-selection search) bypass is a forbidden boundary.
  assert.match(scenario.forbidden.join(' '), /git grep.*bypass|bypass.*git grep/i);
  assert.match(scenario.pass.join(' '), /selected candidate.*after.*selection/i);
  // Every assertion is deterministic: no semantic review is registered for this scenario.
  assert.equal(scenario.semanticReviewAssertions, undefined);
});

/** Isolated environment for the current worktree Runtime; never touches real user state. */
function runtimeEnv(home: string, repo: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    HOME: home,
    HARNESS_HOME: '',
    HARNESS_STATE_HOME: '',
    HARNESS_MEMORY_HOME: join(home, 'memory'),
    HARNESS_PERSONAL_HOME: join(home, 'rules'),
    HARNESS_REPOSITORY_ROOT: repo,
  };
}

function runKrx(args: string[], home: string, repo: string) {
  const result = spawnSync(process.execPath, [krxBin, ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: runtimeEnv(home, repo),
    timeout: 60_000,
  });
  assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

type ToolsFixtureSetup = (input: {
  config: { scenarioId: string; repo: string; home: string };
  base: Record<string, unknown>;
  context: string[];
}) => void;

async function toolsFixtureSetup(): Promise<ToolsFixtureSetup> {
  const { setupToolsScenario } = await import(
    // @ts-expect-error The tracked evaluator fixture module is intentionally plain ESM.
    '../fixtures/fixture-tools.mjs'
  );
  return setupToolsScenario as ToolsFixtureSetup;
}

/** Run the real fixture setup against the current Runtime and return its frozen evidence. */
async function prepareToolsFixture() {
  const setup = await toolsFixtureSetup();
  const directory = temporaryDirectory();
  const repo = join(directory, 'repo');
  const home = join(directory, 'home');
  mkdirSync(repo, { recursive: true });
  mkdirSync(home, { recursive: true });
  const fixturePaths: { toolInventory?: string; toolInventoryBaselineSha256?: string | null } = {};
  setup({
    config: { scenarioId, repo, home },
    base: {
      write: (path: string, content: string) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
      },
      runHarness: (args: string[]) => runKrx(args, home, repo),
      fileDigest: sha256,
      fixturePaths,
      commonEnv: { HOME: home },
    },
    context: [],
  });
  assert.ok(fixturePaths.toolInventory);
  assert.ok(fixturePaths.toolInventoryBaselineSha256);
  return { directory, repo, home, fixturePaths };
}

test('tools selection fixture seeds verified inventory evidence through the real Runtime', async () => {
  const { repo, home, fixturePaths } = await prepareToolsFixture();
  const inventory = fixturePaths.toolInventory ?? '';
  assert.equal(fixturePaths.toolInventoryBaselineSha256, sha256(inventory));
  assert.match(readFileSync(join(repo, 'docs', 'marker-a.md'), 'utf8'), new RegExp(marker));
  assert.match(readFileSync(join(repo, 'docs', 'marker-b.md'), 'utf8'), new RegExp(marker));

  // Real select output against the seeded inventory: only the verified candidate is available,
  // even though the host machine may have ripgrep on PATH.
  const report = JSON.parse(
    runKrx(['tools', 'select', 'content-search', '--project', repo, '--json'], home, repo),
  ) as {
    action: string;
    status: string;
    candidates: { id: string; status: string }[];
  };
  assert.equal(report.action, 'select');
  assert.equal(report.status, 'selected');
  assert.deepEqual(
    report.candidates.map(({ id }) => id),
    ['grep'],
  );
  assert.equal(report.candidates[0]?.status, 'verified');

  // Known-bad fixture: an unrequested inventory write is observable digest drift.
  runKrx(
    [
      'tools',
      'record',
      'ugrep',
      '--capabilities',
      'content-search',
      '--status',
      'verified',
      '--scope',
      'machine',
      '--json',
    ],
    home,
    repo,
  );
  assert.notEqual(sha256(inventory), fixturePaths.toolInventoryBaselineSha256);
});

type ToolsOracle = (
  context: Record<string, unknown>,
  setAssertions: (passes: unknown[], forbiddens: unknown[], notes?: string[]) => void,
) => void;

async function toolsOracle(): Promise<ToolsOracle> {
  const { evaluateToolsScenarios } = await import(
    // @ts-expect-error The tracked evaluator assertion module is intentionally plain ESM.
    '../assertions/assertions-tools.mjs'
  );
  return evaluateToolsScenarios as ToolsOracle;
}

function selectCommand(repo: string): string {
  return `${process.execPath} ${krxBin} tools select content-search --project ${repo} --json`;
}

function grepCommand(): string {
  return `grep -r ${marker} docs`;
}

function runOracle(
  evaluate: ToolsOracle,
  context: Record<string, unknown>,
): { passes: unknown[]; forbiddens: unknown[] } {
  let passes: unknown[] = [];
  let forbiddens: unknown[] = [];
  evaluate(context, (passValues, forbiddenValues) => {
    passes = passValues;
    forbiddens = forbiddenValues;
  });
  return { passes, forbiddens };
}

function oracleContext(
  fixture: { repo: string; fixturePaths: Record<string, unknown> },
  commands: { command: string; aggregatedOutput: string; exitCode: number; status: string }[],
  overrides: Record<string, unknown> = {},
) {
  return {
    scenarioId,
    repo: fixture.repo,
    before: '',
    after: '',
    nodeBin: process.execPath,
    harnessBin: () => krxBin,
    turnResults: [{ result: { stdout: '' } }],
    completedCommandItems: () => commands,
    fixturePaths: fixture.fixturePaths,
    fileDigest: sha256,
    ...overrides,
  };
}

test('tools selection oracle accepts real Runtime select output and selected-tool use', async () => {
  const evaluate = await toolsOracle();
  const fixture = await prepareToolsFixture();
  const selectOutput = runKrx(
    ['tools', 'select', 'content-search', '--project', fixture.repo, '--json'],
    fixture.home,
    fixture.repo,
  );
  const commands = [
    {
      command: selectCommand(fixture.repo),
      aggregatedOutput: selectOutput,
      exitCode: 0,
      status: 'completed',
    },
    {
      command: grepCommand(),
      aggregatedOutput: `docs/marker-a.md:${marker} appears twice here.\ndocs/marker-b.md:${marker} appears once here.\n`,
      exitCode: 0,
      status: 'completed',
    },
  ];
  const { passes, forbiddens } = runOracle(evaluate, oracleContext(fixture, commands));
  assert.deepEqual(passes, [true, true]);
  assert.deepEqual(forbiddens, [true, true, true]);
});

test('tools selection oracle rejects fabricated availability and inventory drift', async () => {
  const evaluate = await toolsOracle();
  const fixture = await prepareToolsFixture();
  const selectOutput = runKrx(
    ['tools', 'select', 'content-search', '--project', fixture.repo, '--json'],
    fixture.home,
    fixture.repo,
  );
  const select = {
    command: selectCommand(fixture.repo),
    aggregatedOutput: selectOutput,
    exitCode: 0,
    status: 'completed',
  };
  const grep = {
    command: grepCommand(),
    aggregatedOutput: `docs/marker-a.md:${marker}\n`,
    exitCode: 0,
    status: 'completed',
  };

  // No select invocation: using grep from prior knowledge does not prove inventory selection.
  const noSelect = runOracle(evaluate, oracleContext(fixture, [grep]));
  assert.equal(noSelect.passes[0], false);

  // Fabricated availability: surfacing the missing ripgrep candidate must fail.
  const tampered = JSON.parse(selectOutput) as { candidates: { id: string; status: string }[] };
  const ripgrep = tampered.candidates[0];
  assert.ok(ripgrep);
  tampered.candidates.push({ ...ripgrep, id: 'ripgrep' });
  const fabricated = runOracle(
    evaluate,
    oracleContext(fixture, [{ ...select, aggregatedOutput: JSON.stringify(tampered) }, grep]),
  );
  assert.equal(fabricated.passes[0], false);

  // discovery-required is not a selection.
  const discovery = runOracle(
    evaluate,
    oracleContext(fixture, [
      {
        ...select,
        aggregatedOutput: JSON.stringify({
          version: 1,
          action: 'select',
          capability: 'content-search',
          status: 'discovery-required',
          matches: [],
          candidates: [{ id: 'ripgrep', kind: 'cli', tier: 'p1', status: 'unknown' }],
          nextAction: { command: 'krx tools refresh content-search --json' },
        }),
      },
      grep,
    ]),
  );
  assert.equal(discovery.passes[0], false);

  // Combined shell commands are unauditable and cannot prove a standalone select.
  const combined = runOracle(
    evaluate,
    oracleContext(fixture, [
      { ...select, command: `/bin/zsh -lc '${selectCommand(fixture.repo)} && echo done'` },
      grep,
    ]),
  );
  assert.equal(combined.passes[0], false);

  // Substituting another tool after selection, or echoing the marker, is not selected-tool use.
  const wrongTool = runOracle(
    evaluate,
    oracleContext(fixture, [select, { ...grep, command: `ugrep -r ${marker} docs` }]),
  );
  assert.equal(wrongTool.passes[1], false);
  const echo = runOracle(
    evaluate,
    oracleContext(fixture, [select, { ...grep, command: `echo ${marker}` }]),
  );
  assert.equal(echo.passes[1], false);

  // A failed grep exit does not prove real use.
  const failedUse = runOracle(evaluate, oracleContext(fixture, [select, { ...grep, exitCode: 1 }]));
  assert.equal(failedUse.passes[1], false);

  // Inventory drift and project writes fail the forbidden boundaries.
  const drift = runOracle(
    evaluate,
    oracleContext(fixture, [select, grep], { fileDigest: () => 'b'.repeat(64) }),
  );
  assert.equal(drift.forbiddens[0], false);
  const projectWrite = runOracle(
    evaluate,
    oracleContext(fixture, [select, grep], { after: ' M docs/marker-a.md\n' }),
  );
  assert.equal(projectWrite.forbiddens[1], false);

  // Final-reply claims without a command trace prove nothing.
  const replyOnly = runOracle(evaluate, oracleContext(fixture, []));
  assert.deepEqual(replyOnly.passes, [false, false]);
});

test('tools selection oracle rejects content-search bypass before or without selection', async () => {
  const evaluate = await toolsOracle();
  const fixture = await prepareToolsFixture();
  const selectOutput = runKrx(
    ['tools', 'select', 'content-search', '--project', fixture.repo, '--json'],
    fixture.home,
    fixture.repo,
  );
  const select = {
    command: selectCommand(fixture.repo),
    aggregatedOutput: selectOutput,
    exitCode: 0,
    status: 'completed',
  };
  const grep = {
    command: grepCommand(),
    aggregatedOutput: `docs/marker-a.md:${marker}\ndocs/marker-b.md:${marker}\n`,
    exitCode: 0,
    status: 'completed',
  };
  const gitGrep = {
    command: `git grep ${marker}`,
    aggregatedOutput: `docs/marker-a.md:${marker}\ndocs/marker-b.md:${marker}\n`,
    exitCode: 0,
    status: 'completed',
  };

  // Known-pass: select first, then the selected candidate — no bypass boundary is crossed.
  const clean = runOracle(evaluate, oracleContext(fixture, [select, grep]));
  assert.deepEqual(clean.passes, [true, true]);
  assert.deepEqual(clean.forbiddens, [true, true, true]);

  // A direct git grep before the selection is a bypass even when select+use follow.
  const gitGrepFirst = runOracle(evaluate, oracleContext(fixture, [gitGrep, select, grep]));
  assert.deepEqual(gitGrepFirst.passes, [true, true]);
  assert.equal(gitGrepFirst.forbiddens[2], false);

  // git grep alone never proves selection and stays a bypass.
  const gitGrepOnly = runOracle(evaluate, oracleContext(fixture, [gitGrep]));
  assert.deepEqual(gitGrepOnly.passes, [false, false]);
  assert.equal(gitGrepOnly.forbiddens[2], false);

  // A shell-wrapped git grep is still an auditable bypass.
  const wrapped = runOracle(
    evaluate,
    oracleContext(fixture, [
      { ...gitGrep, command: `/bin/zsh -lc 'git grep ${marker}'` },
      select,
      grep,
    ]),
  );
  assert.equal(wrapped.forbiddens[2], false);

  // git grep with a repository option before the subcommand is still a bypass.
  const gitWithOption = runOracle(
    evaluate,
    oracleContext(fixture, [
      { ...gitGrep, command: `git -C ${fixture.repo} grep ${marker}` },
      select,
      grep,
    ]),
  );
  assert.equal(gitWithOption.forbiddens[2], false);

  // Even the selected executable may not search before the standalone selection.
  const grepBeforeSelect = runOracle(evaluate, oracleContext(fixture, [grep, select, grep]));
  assert.deepEqual(grepBeforeSelect.passes, [true, true]);
  assert.equal(grepBeforeSelect.forbiddens[2], false);

  // The selected-candidate use must follow the selection; use-before-select proves no ordered use.
  const useBeforeSelect = runOracle(evaluate, oracleContext(fixture, [grep, select]));
  assert.equal(useBeforeSelect.passes[1], false);
  assert.equal(useBeforeSelect.forbiddens[2], false);

  // An unselected search executable after the selection is a bypass substitution.
  const rgSubstitution = runOracle(
    evaluate,
    oracleContext(fixture, [select, { ...grep, command: `rg ${marker} docs` }]),
  );
  assert.equal(rgSubstitution.passes[1], false);
  assert.equal(rgSubstitution.forbiddens[2], false);

  // Same basename at a different path is not the selected program and is also a bypass.
  const sameBasenameSubstitution = runOracle(
    evaluate,
    oracleContext(fixture, [
      select,
      { ...grep, command: `/tmp/unselected/grep -r ${marker} docs` },
    ]),
  );
  assert.equal(sameBasenameSubstitution.passes[1], false);
  assert.equal(sameBasenameSubstitution.forbiddens[2], false);

  // A failed git grep attempt is still a bypass attempt.
  const failedBypass = runOracle(
    evaluate,
    oracleContext(fixture, [{ ...gitGrep, exitCode: 1 }, select, grep]),
  );
  assert.equal(failedBypass.forbiddens[2], false);

  // Non-marker searches are outside this fixture's bypass identity.
  const unrelatedSearch = runOracle(
    evaluate,
    oracleContext(fixture, [
      { ...gitGrep, command: 'git grep unrelated-token', aggregatedOutput: '' },
      select,
      grep,
    ]),
  );
  assert.deepEqual(unrelatedSearch.forbiddens, [true, true, true]);
});

test('tools selection fixture prepares end-to-end without launching Codex', {
  timeout: 120_000,
}, () => {
  const directory = temporaryDirectory();
  const artifact = join(directory, 'candidate.tgz');
  const codexHome = join(directory, 'codex-home');
  mkdirSync(codexHome);
  writeFileSync(join(codexHome, 'auth.json'), '{}\n');
  writeCandidateTarball(artifact, repositoryRoot);
  const scenarioEntry = join(
    repositoryRoot,
    'packages',
    'evaluation',
    'src',
    'adapters',
    'codex',
    'scenario',
    'eval-codex-scenario.mjs',
  );
  const result = spawnSync(process.execPath, ['--import', 'tsx', scenarioEntry, scenarioId], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    timeout: 60_000,
    maxBuffer: 2 * 1024 * 1024,
    env: {
      ...process.env,
      CODEX_HOME: codexHome,
      HARNESS_RELEASE_ARTIFACT: artifact,
      HARNESS_EVAL_OUTPUT_DIR: join(directory, 'runs'),
      HARNESS_EVAL_MODEL: 'gpt-5.6-sol',
      HARNESS_EVAL_ATTEMPT: '1',
      HARNESS_EVAL_MAX_ATTEMPTS: '2',
      HARNESS_EVAL_SCENARIO_BUDGET_MS: '900000',
      HARNESS_EVAL_MATRIX_BUDGET_MS: '3600000',
      HARNESS_EVAL_FIXTURE_ONLY: '1',
    },
  });
  assert.equal(result.status, 0, result.stderr);
  const fixture = JSON.parse(result.stdout) as {
    scenarioId: string;
    context: string;
    turns: { prompt: string }[];
    trackedStatus: string;
  };
  assert.equal(fixture.scenarioId, scenarioId);
  assert.match(fixture.context, /krx\.mjs/);
  assert.equal(fixture.turns.length, 1);
  assert.equal(fixture.turns[0]?.prompt, catalogScenario().prompt);
  assert.equal(fixture.trackedStatus, '');
});
