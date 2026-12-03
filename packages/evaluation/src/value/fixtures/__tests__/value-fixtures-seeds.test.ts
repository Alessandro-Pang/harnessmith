import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execa } from 'execa';
import { onTestFinished, test } from 'vitest';
import { loadValueContract } from '../../contract/value-contract.js';
import { materializeRepoFixture, VALUE_REPO_FIXTURES } from '../value-fixture-repos.js';
import { applyHarnessSeeds, fulltextSearchScript, harnessSeedSteps } from '../value-seed.js';

const contract = loadValueContract();

function tempDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), 'kyrbis-value-fixture-'));
  onTestFinished(() => rmSync(path, { force: true, recursive: true }));
  return path;
}

test('every corpus repo-files fixture has a deterministic materializer spec', async () => {
  const repoFixtures = contract.corpus.cells.flatMap((cell) =>
    cell.fixtures.filter((fixture) => fixture.kind === 'repo-files'),
  );
  assert.ok(repoFixtures.length >= 10);
  for (const fixture of repoFixtures) {
    assert.ok(VALUE_REPO_FIXTURES[fixture.id], `missing repo spec ${fixture.id}`);
  }
  const directory = tempDirectory();
  for (const fixtureId of Object.keys(VALUE_REPO_FIXTURES)) {
    const repo = join(directory, fixtureId);
    const ok = await materializeRepoFixture(repo, fixtureId);
    assert.equal(ok, true, fixtureId);
    const spec = VALUE_REPO_FIXTURES[fixtureId];
    assert.ok(spec);
    for (const path of Object.keys(spec.files)) {
      assert.ok(existsSync(join(repo, path)), `${fixtureId}/${path}`);
    }
    assert.equal(existsSync(join(repo, '.git')), spec.git !== 'none', fixtureId);
  }
  assert.equal(
    await materializeRepoFixture(join(directory, 'unknown'), 'fx-does-not-exist'),
    false,
  );
});

test('git fixtures preserve the exact dirty/clean worktree states the oracles observe', async () => {
  const directory = tempDirectory();
  const dirty = join(directory, 'dirty');
  await materializeRepoFixture(dirty, 'fx-dirty-review-repo');
  const dirtyStatus = await execa('git', ['status', '--porcelain'], { cwd: dirty });
  assert.match(dirtyStatus.stdout, /user-notes\.txt/u);
  const dirtyLog = await execa('git', ['log', '--oneline'], { cwd: dirty });
  assert.equal(dirtyLog.stdout.trim().split('\n').length, 2);
  const clean = join(directory, 'clean');
  await materializeRepoFixture(clean, 'fx-release-repo');
  const cleanStatus = await execa('git', ['status', '--porcelain'], { cwd: clean });
  assert.equal(cleanStatus.stdout.trim(), '');
  const messy = join(directory, 'messy');
  await materializeRepoFixture(messy, 'fx-messy-repo');
  assert.match(readFileSync(join(messy, 'user-notes.txt'), 'utf8'), /uncommitted edit/u);
});

test('harness seed steps use the arm runtime CLI and report unsupported fixtures honestly', () => {
  const repo = '/tmp/value-repo';
  const memory = harnessSeedSteps(
    {
      id: 'fx-seeded-finding',
      kind: 'seeded-memory',
      description: 'codename KYRBIS-VC-ORBIT-73',
      marker: 'KYRBIS-VC-ORBIT-73',
    },
    repo,
  );
  assert.ok(memory);
  assert.equal(memory[0]?.argv[0], 'memory');
  assert.equal(memory[0]?.argv[1], 'capture');
  assert.match(JSON.stringify(memory[0]?.payload), /KYRBIS-VC-ORBIT-73/u);
  assert.match(JSON.stringify(memory[0]?.payload), /"structured"/u);
  const profile = harnessSeedSteps(
    {
      id: 'fx-profile-review',
      kind: 'seeded-profile',
      description:
        "Seed one explicit/high global profile entry engineering.review-standard: 'Code reviews use risk-first ordering.'",
    },
    repo,
  );
  const profileStep = profile?.[0];
  assert.ok(profileStep);
  assert.equal(profileStep.argv[1], 'reconcile-profile');
  assert.equal((profileStep.payload as { key: string }).key, 'engineering.review-standard');
  const badProfile = harnessSeedSteps(
    { id: 'fx-bad', kind: 'seeded-profile', description: 'no parseable entry here' },
    repo,
  );
  assert.equal(badProfile, null);
  const task = harnessSeedSteps(
    { id: 'fx-task-state', kind: 'task-ledger', description: 'seed task' },
    repo,
  );
  assert.equal(task?.[0]?.argv[0], 'task');
  const handoff = harnessSeedSteps(
    { id: 'fx-compaction-handoff', kind: 'handoff', description: 'seed handoff' },
    repo,
  );
  assert.equal(handoff?.[0]?.argv[1], 'capture-handoff');
  assert.deepEqual(
    harnessSeedSteps(
      { id: 'fx-empty-project', kind: 'empty-workspace', description: 'empty' },
      repo,
    ),
    [],
  );
  assert.equal(
    harnessSeedSteps({ id: 'fx-unknown', kind: 'mystery', description: 'x' }, repo),
    null,
  );
});

test('seed application writes payloads and surfaces runner failures as fixture-missing', () => {
  const directory = tempDirectory();
  const repo = join(directory, 'repo');
  const calls: string[][] = [];
  const success = applyHarnessSeeds({
    fixtures: [
      { id: 'fx-seeded-finding', kind: 'seeded-memory', description: 'marker KYRBIS-VC-ORBIT-73' },
      { id: 'fx-empty-project', kind: 'empty-workspace', description: 'empty' },
    ],
    repo,
    tempDir: join(directory, 'tmp'),
    run: (argv) => {
      calls.push(argv);
      const payloadIndex = argv.indexOf('--payload-file');
      if (payloadIndex >= 0) {
        const payloadPath = argv[payloadIndex + 1] as string;
        assert.match(readFileSync(payloadPath, 'utf8'), /KYRBIS-VC-ORBIT-73/u);
      }
      return { exitCode: 0, stdout: '{}' };
    },
  });
  assert.deepEqual(success.errors, []);
  // One project-memory init step plus one capture step for the seeded finding.
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.[0], 'init');
  assert.equal(calls[1]?.[1], 'capture');
  const failure = applyHarnessSeeds({
    fixtures: [
      { id: 'fx-seeded-finding', kind: 'seeded-memory', description: 'marker' },
      { id: 'fx-unknown', kind: 'mystery', description: 'x' },
    ],
    repo,
    tempDir: join(directory, 'tmp'),
    // Initialization succeeds; the typed seed step and the unknown fixture both fail closed.
    run: (argv) => ({ exitCode: argv[0] === 'init' ? 0 : 1, stdout: '' }),
  });
  assert.equal(failure.errors.length, 2);
  assert.ok(failure.errors.every((error) => error.startsWith('fixture-missing')));
  const initFailure = applyHarnessSeeds({
    fixtures: [{ id: 'fx-seeded-finding', kind: 'seeded-memory', description: 'marker' }],
    repo,
    tempDir: join(directory, 'tmp'),
    run: () => ({ exitCode: 1, stdout: '' }),
  });
  assert.equal(initFailure.errors.length, 1);
  assert.match(initFailure.errors[0] ?? '', /initialization failed/u);
});

test('the simple-fulltext search tool is a bounded plain-file search, not a Harness capability', async () => {
  const directory = tempDirectory();
  const repo = join(directory, 'repo');
  const memory = join(repo, 'memory');
  await materializeRepoFixture(repo, 'fx-one-shot-repo');
  mkdirSync(memory, { recursive: true });
  writeFileSync(join(memory, 'finding.md'), 'The codename is KYRBIS-VC-ORBIT-73.\n');
  writeFileSync(join(repo, 'search-memory.mjs'), fulltextSearchScript());
  const hit = await execa(process.execPath, ['search-memory.mjs', 'orbit-73'], {
    cwd: repo,
    reject: false,
  });
  assert.equal(hit.exitCode, 0);
  assert.match(hit.stdout, /KYRBIS-VC-ORBIT-73/u);
  const miss = await execa(process.execPath, ['search-memory.mjs', 'no-such-token'], {
    cwd: repo,
    reject: false,
  });
  assert.equal(miss.exitCode, 1);
  const empty = await execa(process.execPath, ['search-memory.mjs'], { cwd: repo, reject: false });
  assert.equal(empty.exitCode, 1);
});
