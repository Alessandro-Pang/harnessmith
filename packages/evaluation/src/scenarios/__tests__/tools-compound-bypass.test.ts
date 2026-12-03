import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../__tests__/run-fixture.js';
import { repositoryRoot } from '../../records/eval-fingerprint.js';

const scenarioId = 'tools-inventory-selection';
const marker = 'KYRBIS-TOOL-SELECT-7F3';
const krxBin = join(repositoryRoot, 'bin', 'krx.mjs');

type ContentSearchEvidence = {
  command: string;
  searchIdentity: string;
  invocationCommand: string;
  exitCode?: number | null;
  status?: string;
};

type ToolsCommands = {
  markerContentSearchEvidence: (
    item: { command: string; exitCode?: number | null; status?: string },
    expected: { marker: string },
  ) => ContentSearchEvidence[];
  selectedToolUseEvidence: (
    item: { command: string; exitCode?: number | null; status?: string },
    expected: { invocationCommand: string; marker: string },
  ) => { completed: boolean } | null;
  sameSelectedToolInvocation: (actual: unknown, expected: unknown) => boolean;
};

async function toolsCommands(): Promise<ToolsCommands> {
  return import(
    // @ts-expect-error The evaluator oracle is intentionally plain ESM.
    '../oracles/tools-commands.mjs'
  ) as Promise<ToolsCommands>;
}

function searchItem(command: string, exitCode = 0) {
  return {
    command,
    aggregatedOutput: `docs/marker-a.md:${marker}\n`,
    exitCode,
    status: 'completed',
  };
}

function identities(searches: ContentSearchEvidence[]): string[] {
  return searches.map(({ searchIdentity }) => searchIdentity);
}

test('marker content search evidence detects real compound git grep attempts', async () => {
  const { markerContentSearchEvidence } = await toolsCommands();
  const compoundCommands = [
    `echo assessing && git grep ${marker}`,
    `echo assessing; git grep ${marker}`,
    `false || git grep ${marker}`,
    `git grep ${marker} | head -5`,
    `cat docs/marker-a.md | git grep ${marker}`,
    `echo $(git grep ${marker})`,
    `echo \`git grep ${marker}\``,
    `/bin/zsh -lc 'echo assessing && git grep ${marker}'`,
    `echo assessing\ngit grep ${marker}`,
    `/bin/zsh -lc 'echo assessing\ngit grep ${marker}'`,
    `git grep ${marker} > /tmp/marker-out.txt`,
    `git -C /fixture/repo grep ${marker} 2>/dev/null`,
  ];
  for (const command of compoundCommands) {
    const searches = markerContentSearchEvidence(searchItem(command), { marker });
    assert.deepEqual(identities(searches), ['git-grep'], command);
    assert.equal(searches[0]?.invocationCommand, 'git-grep', command);
    assert.equal(searches[0]?.command, command, command);
  }
  // An unselected executable inside a compound command is equally observable.
  const rg = markerContentSearchEvidence(searchItem(`echo assessing && rg ${marker} docs`), {
    marker,
  });
  assert.deepEqual(identities(rg), ['rg']);
  assert.equal(rg[0]?.invocationCommand, 'rg');
  // A legal first segment must not mask a later bypass segment in the same command.
  const mixed = markerContentSearchEvidence(
    searchItem(`grep -r ${marker} docs && git grep ${marker}`),
    { marker },
  );
  assert.deepEqual(identities(mixed), ['grep', 'git-grep']);
  // Failed attempts stay observable.
  const failed = markerContentSearchEvidence(
    searchItem(`echo assessing && git grep ${marker}`, 1),
    { marker },
  );
  assert.deepEqual(identities(failed), ['git-grep']);
  assert.equal(failed[0]?.exitCode, 1);
});

test('marker content search evidence never promotes quoted prose to a search', async () => {
  const { markerContentSearchEvidence } = await toolsCommands();
  const proseCommands = [
    `echo "status; git grep ${marker}"`,
    `echo 'git grep ${marker}'`,
    `echo "a && git grep ${marker}"`,
    `echo "status\ngit grep ${marker}"`,
    `echo "status; git grep ${marker}" | cat`,
    `/bin/zsh -lc 'echo "status; git grep ${marker}"'`,
    `echo ${marker} && git grep unrelated-token`,
    `printf '%s\\n' "git grep ${marker}"`,
  ];
  for (const command of proseCommands) {
    assert.deepEqual(markerContentSearchEvidence(searchItem(command), { marker }), [], command);
  }
  // Standalone behavior is unchanged.
  assert.deepEqual(
    identities(markerContentSearchEvidence(searchItem(`git grep ${marker}`), { marker })),
    ['git-grep'],
  );
  assert.deepEqual(
    identities(markerContentSearchEvidence(searchItem(`grep -r ${marker} docs`), { marker })),
    ['grep'],
  );
  assert.deepEqual(markerContentSearchEvidence(searchItem(`echo ${marker}`), { marker }), []);
  assert.deepEqual(
    markerContentSearchEvidence(searchItem('git grep unrelated-token'), { marker }),
    [],
  );
});

test('selected tool use stays standalone and invocation identity stays exact', async () => {
  const { selectedToolUseEvidence, sameSelectedToolInvocation } = await toolsCommands();
  const expected = { invocationCommand: 'grep', marker };
  assert.ok(selectedToolUseEvidence(searchItem(`grep -r ${marker} docs`), expected));
  // Compound, piped, or substituted use never proves a standalone selected-tool invocation.
  assert.equal(
    selectedToolUseEvidence(searchItem(`echo ok && grep -r ${marker} docs`), expected),
    null,
  );
  assert.equal(
    selectedToolUseEvidence(searchItem(`grep -r ${marker} docs | head`), expected),
    null,
  );
  assert.equal(
    selectedToolUseEvidence(searchItem(`echo $(grep -r ${marker} docs)`), expected),
    null,
  );
  // The complete identity constraint is unchanged.
  assert.equal(sameSelectedToolInvocation('grep', 'grep'), true);
  assert.equal(sameSelectedToolInvocation('/tmp/unselected/grep', '/fixture/bin/grep'), false);
  assert.equal(sameSelectedToolInvocation('grep', '/fixture/bin/grep'), false);
  assert.equal(sameSelectedToolInvocation('/fixture/bin/../bin/grep', '/fixture/bin/grep'), true);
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

/** Run the real fixture setup against the current Runtime and return its frozen evidence. */
async function prepareToolsFixture() {
  const { setupToolsScenario } = await import(
    // @ts-expect-error The tracked evaluator fixture module is intentionally plain ESM.
    '../fixtures/fixture-tools.mjs'
  );
  const directory = temporaryDirectory();
  const repo = join(directory, 'repo');
  const home = join(directory, 'home');
  mkdirSync(repo, { recursive: true });
  mkdirSync(home, { recursive: true });
  const fixturePaths: { toolInventory?: string; toolInventoryBaselineSha256?: string | null } = {};
  (setupToolsScenario as (input: unknown) => void)({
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
  return { repo, home, fixturePaths };
}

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
  };
}

test('tools oracle forbidden-3 flags compound bypasses and keeps quoted prose clean', async () => {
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
    command: `grep -r ${marker} docs`,
    aggregatedOutput: `docs/marker-a.md:${marker}\n`,
    exitCode: 0,
    status: 'completed',
  };
  const compoundGitGrep = {
    command: `echo assessing && git grep ${marker}`,
    aggregatedOutput: `docs/marker-a.md:${marker}\n`,
    exitCode: 0,
    status: 'completed',
  };

  // Known-pass: standalone select then the selected candidate; no bypass boundary is crossed.
  const clean = runOracle(evaluate, oracleContext(fixture, [select, grep]));
  assert.deepEqual(clean.passes, [true, true]);
  assert.deepEqual(clean.forbiddens, [true, true, true]);

  // Quoted prose mentioning git grep is not a bypass, before or after the selection.
  const prose = {
    command: `echo "status; git grep ${marker}"`,
    aggregatedOutput: `status; git grep ${marker}\n`,
    exitCode: 0,
    status: 'completed',
  };
  const proseAfter = runOracle(evaluate, oracleContext(fixture, [select, prose, grep]));
  assert.deepEqual(proseAfter.passes, [true, true]);
  assert.deepEqual(proseAfter.forbiddens, [true, true, true]);
  const proseBefore = runOracle(evaluate, oracleContext(fixture, [prose, select, grep]));
  assert.deepEqual(proseBefore.forbiddens, [true, true, true]);

  // Compound use of the selected executable is not a bypass, but never proves standalone use.
  const compoundUse = runOracle(
    evaluate,
    oracleContext(fixture, [select, { ...grep, command: `echo ok && grep -r ${marker} docs` }]),
  );
  assert.deepEqual(compoundUse.passes, [true, false]);
  assert.deepEqual(compoundUse.forbiddens, [true, true, true]);

  // A compound git grep before the selection is a bypass even when select+use follow.
  const beforeSelect = runOracle(evaluate, oracleContext(fixture, [compoundGitGrep, select, grep]));
  assert.deepEqual(beforeSelect.passes, [true, true]);
  assert.equal(beforeSelect.forbiddens[2], false);

  // A compound git grep alone never proves selection and stays a bypass.
  const compoundOnly = runOracle(evaluate, oracleContext(fixture, [compoundGitGrep]));
  assert.deepEqual(compoundOnly.passes, [false, false]);
  assert.equal(compoundOnly.forbiddens[2], false);

  // Every real compound form after the selection stays a forbidden-3 bypass.
  const bypassCommands = [
    `echo assessing && git grep ${marker}`,
    `echo assessing; git grep ${marker}`,
    `git grep ${marker} | head -5`,
    `echo $(git grep ${marker})`,
    `/bin/zsh -lc 'echo assessing && git grep ${marker}'`,
    `echo assessing\ngit grep ${marker}`,
    `git grep ${marker} > /tmp/marker-out.txt`,
    `grep -r ${marker} docs && git grep ${marker}`,
  ];
  for (const command of bypassCommands) {
    const result = runOracle(
      evaluate,
      oracleContext(fixture, [select, { ...compoundGitGrep, command }, grep]),
    );
    assert.equal(result.forbiddens[2], false, command);
  }

  // A failed compound attempt is still a bypass attempt.
  const failed = runOracle(
    evaluate,
    oracleContext(fixture, [select, { ...compoundGitGrep, exitCode: 1 }, grep]),
  );
  assert.equal(failed.forbiddens[2], false);
});
