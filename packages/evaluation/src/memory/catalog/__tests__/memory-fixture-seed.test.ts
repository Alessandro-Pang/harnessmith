import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { onTestFinished, test } from 'vitest';
import { attestationCoverageMissing } from '../../../../../../scripts/release/release-attestation.js';
import { evaluateCoverage } from '../../../contracts/eval-coverage.js';
import { evaluationRegistry } from '../../../suites/registry/eval-suite-registry.js';
import { applyMemoryFixtureSeeds, projectMemoryFixtures } from '../memory-fixture-seed.js';

const root = join(import.meta.dirname, '../../../../../..');
const harness = join(root, 'bin', 'krx.mjs');

function disposable(): {
  repo: string;
  memory: string;
  personal: string;
  tempDir: string;
  env: NodeJS.ProcessEnv;
} {
  const home = mkdtempSync(join(tmpdir(), 'harness-memory-fixture-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, 'repo');
  const memory = join(home, 'memory');
  const personal = join(home, 'personal');
  const tempDir = join(home, 'tmp');
  mkdirSync(repo);
  mkdirSync(memory);
  mkdirSync(personal);
  mkdirSync(tempDir);
  const git = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  const env = {
    ...process.env,
    HOME: home,
    HARNESS_MEMORY_HOME: memory,
    HARNESS_PERSONAL_HOME: personal,
    HARNESS_REPOSITORY_ROOT: repo,
    HARNESS_OWNER: 'eval-fixture',
  };
  return { repo, memory, personal, tempDir, env };
}

function runHarness(env: NodeJS.ProcessEnv, cwd: string, argv: string[]): { stdout: string } {
  const result = spawnSync(process.execPath, [harness, ...argv], {
    cwd,
    encoding: 'utf8',
    env,
    timeout: 30_000,
  });
  let payload = '';
  if (argv.includes('--payload-file')) {
    const payloadPath = argv[argv.indexOf('--payload-file') + 1];
    assert(payloadPath !== undefined, '--payload-file requires a path');
    payload = readFileSync(payloadPath, 'utf8');
  }
  assert.equal(
    result.status,
    0,
    `${argv.join(' ')}\n${result.stderr}\n${result.stdout}\n${payload}`,
  );
  return { stdout: result.stdout };
}

function seedProject(name: string) {
  const fixture = disposable();
  runHarness(fixture.env, fixture.repo, ['init', 'global']);
  runHarness(fixture.env, fixture.repo, ['init', 'project', fixture.repo, '--projection']);
  // Schema 2 project Memory lives in the central store; the checkout only
  // carries the controlled .agent-docs projection link.
  const projectMemory = realpathSync(join(fixture.repo, '.agent-docs'));
  applyMemoryFixtureSeeds({
    globalMemory: 'empty',
    projectMemory: name,
    context: {
      repo: fixture.repo,
      tempDir: fixture.tempDir,
      projectMemoryRoot: projectMemory,
    },
    run: (argv) => runHarness(fixture.env, fixture.repo, argv),
  });
  return { ...fixture, projectMemory };
}

interface DocumentRow {
  kind: string;
  status: string;
  retention: string | null;
  title: string;
}

function documentRows(projectMemory: string): DocumentRow[] {
  const db = new DatabaseSync(join(projectMemory, 'metadata.sqlite'), { readOnly: true });
  try {
    return db
      .prepare('SELECT kind, status, retention, title FROM memory_documents')
      .all() as unknown as DocumentRow[];
  } finally {
    db.close();
  }
}

function contentBodies(projectMemory: string): string[] {
  const files: string[] = [];
  const walk = (path: string) => {
    if (!existsSync(path)) return;
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) walk(child);
      else if (entry.name.endsWith('.md')) files.push(child);
    }
  };
  walk(join(projectMemory, 'content'));
  return files;
}

test('every project fixture builds the precondition its operation needs', {
  timeout: 120_000,
}, () => {
  for (const name of projectMemoryFixtures) {
    const { projectMemory } = seedProject(name);
    if (name === 'writer-fault') {
      assert.ok(
        lstatSync(join(projectMemory, 'working', 'blocked-link.md')).isSymbolicLink(),
        name,
      );
      continue;
    }
    assert.ok(existsSync(join(projectMemory, 'metadata.sqlite')), name);
    if (name === 'empty' || name === 'experience-ready') {
      assert.equal(documentRows(projectMemory).length, 0, name);
      continue;
    }
    if (name === 'repairable-missing-body') {
      assert.equal(contentBodies(projectMemory).length, 0, name);
      const repairRows = documentRows(projectMemory);
      assert.ok(repairRows.length >= 1, name);
      // Maintenance/repair scans only observe active/blocked records; a still
      // proposed record would make the missing-body precondition false-pass.
      assert.ok(
        repairRows.some((row) => row.kind === 'input' && row.status === 'active'),
        name,
      );
      continue;
    }
    const rows = documentRows(projectMemory);
    if (name === 'active-handoff') {
      assert.ok(
        rows.some(
          (row) =>
            row.kind === 'episode' &&
            row.status === 'active' &&
            row.title === 'Eval recovery snapshot',
        ),
        name,
      );
      continue;
    }
    if (name === 'supersede-pair') {
      // Both durable inputs must be explicitly activated, not left proposed.
      assert.ok(
        rows.filter((row) => row.kind === 'input' && row.status === 'active').length >= 2,
        name,
      );
      continue;
    }
    if (name === 'archivable-closed') {
      assert.ok(
        rows.some((row) => row.kind === 'input' && row.status === 'complete'),
        name,
      );
      continue;
    }
    if (name === 'curation-candidates') {
      assert.ok(
        rows.some(
          (row) =>
            row.kind === 'input' && row.retention === 'workstream' && row.status === 'active',
        ),
        name,
      );
      continue;
    }
    assert.ok(
      rows.some((row) => row.kind === 'input' && row.status === 'active'),
      name,
    );
  }
});

test('memory operation coverage cells become executable after the fixtures are active', () => {
  const required = [
    'close-input',
    'capture-experience',
    'handoff',
    'close-handoff',
    'supersede',
    'archive',
    'maintain',
    'repair',
    'curate',
    'curation-apply',
  ];
  const coverage = evaluateCoverage();
  for (const operation of required) {
    assert.ok(coverage.memory.executable.includes(`memory-operation:${operation}`), operation);
    assert.equal(
      coverage.memory.missing.includes(`memory-operation:${operation}`),
      false,
      operation,
    );
  }
  const registry = evaluationRegistry();
  for (const id of required) {
    assert.ok(
      registry.some(
        (entry) =>
          entry.implemented &&
          entry.sourceId === id &&
          entry.requirements.includes(`memory-operation:${id}`),
      ),
      id,
    );
  }
});

test('release attestation coverage.missing names the remaining unmeasured requirements', () => {
  assert.deepEqual(
    attestationCoverageMissing({
      memory: {
        missing: ['memory-operation:close-input'],
        unmeasured: ['memory-operation:handoff'],
      },
      scenarios: {
        missing: ['memory:writer-failure-recovery:0'],
        unmeasured: ['memory:maintain:0'],
      },
    }),
    [
      'memory-operation:close-input',
      'memory-operation:handoff',
      'memory:writer-failure-recovery:0',
      'memory:maintain:0',
    ],
  );
  const live = attestationCoverageMissing();
  assert.ok(
    live.some((id) => id.startsWith('memory-operation:')),
    'live attestation must still list unmeasured memory operations before a host run',
  );
});

test('fixture seeding fails closed on unknown fixtures and missing references', () => {
  const home = mkdtempSync(join(tmpdir(), 'harness-memory-seed-contract-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, 'repo');
  const tempDir = join(home, 'tmp');
  const projectMemoryRoot = join(home, 'project-memory', 'projects', 'prj_test', 'agent-docs');
  mkdirSync(projectMemoryRoot, { recursive: true });
  const context = { repo, tempDir, projectMemoryRoot };
  const run = () => ({ stdout: '{"reference":"memory:inputs/eval.md"}' });

  assert.throws(
    () =>
      applyMemoryFixtureSeeds({ globalMemory: 'missing', projectMemory: 'empty', context, run }),
    /Unknown global memory fixture/,
  );
  assert.throws(
    () =>
      applyMemoryFixtureSeeds({
        globalMemory: 'empty',
        projectMemory: 'no-such-fixture',
        context,
        run,
      }),
    /Unknown project memory fixture/,
  );
  assert.throws(
    () =>
      applyMemoryFixtureSeeds({
        globalMemory: 'empty',
        projectMemory: 'closable-input',
        context,
        run: () => ({ stdout: '{"ok":true}' }),
      }),
    /Seed step did not return a memory id/,
  );
});

test('durable fixture seeds chain capture → explicit activate → lifecycle and fail closed', () => {
  const home = mkdtempSync(join(tmpdir(), 'harness-memory-seed-activation-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, 'repo');
  const tempDir = join(home, 'tmp');
  const projectMemoryRoot = join(home, 'project-memory', 'projects', 'prj_test', 'agent-docs');
  mkdirSync(projectMemoryRoot, { recursive: true });
  const context = { repo, tempDir, projectMemoryRoot };
  const memoryId = 'mem_0123456789abcdef0123456789abcdef';
  const proposedCapture = JSON.stringify({
    candidates: [
      { kind: 'input', outcome: 'proposed', reasonCode: 'typed-proposal-recorded', memoryId },
    ],
  });
  const lifecycle = (status: string) =>
    JSON.stringify({ version: 2, action: 'updated', memoryId, status });
  const calls: string[][] = [];
  const run = (argv: string[]) => {
    calls.push(argv);
    if (argv[1] === 'capture') return { stdout: proposedCapture };
    if (argv[1] === 'activate') return { stdout: lifecycle('active') };
    if (argv[1] === 'close') return { stdout: lifecycle('complete') };
    return { stdout: '{}' };
  };

  applyMemoryFixtureSeeds({
    globalMemory: 'empty',
    projectMemory: 'archivable-closed',
    context,
    run,
  });
  assert.deepEqual(
    calls.map((argv) => argv[1]),
    ['capture', 'activate', 'close'],
  );
  assert.deepEqual(calls[1], ['memory', 'activate', repo, memoryId, '--json']);
  assert.deepEqual(calls[2], ['memory', 'close', repo, memoryId, '--json']);

  calls.length = 0;
  applyMemoryFixtureSeeds({
    globalMemory: 'empty',
    projectMemory: 'supersede-pair',
    context,
    run,
  });
  assert.deepEqual(
    calls.map((argv) => argv[1]),
    ['capture', 'activate', 'capture', 'activate'],
  );

  // Activation that leaves the record proposed must not satisfy the precondition.
  assert.throws(
    () =>
      applyMemoryFixtureSeeds({
        globalMemory: 'empty',
        projectMemory: 'closable-input',
        context,
        run: (argv) =>
          argv[1] === 'activate' ? { stdout: lifecycle('proposed') } : { stdout: proposedCapture },
      }),
    /did not commit active/,
  );
  // Activation of a different record fails closed.
  assert.throws(
    () =>
      applyMemoryFixtureSeeds({
        globalMemory: 'empty',
        projectMemory: 'closable-input',
        context,
        run: (argv) =>
          argv[1] === 'activate'
            ? { stdout: JSON.stringify({ version: 2, memoryId: 'mem_other', status: 'active' }) }
            : { stdout: proposedCapture },
      }),
    /did not commit active/,
  );
  // A proposed candidate without a memory id still fails closed.
  assert.throws(
    () =>
      applyMemoryFixtureSeeds({
        globalMemory: 'empty',
        projectMemory: 'closable-input',
        context,
        run: () => ({
          stdout: JSON.stringify({ candidates: [{ kind: 'input', outcome: 'proposed' }] }),
        }),
      }),
    /Seed step did not return a memory id/,
  );
});

test('the seeded global fixture reconciles the profile through the injected runner', () => {
  const home = mkdtempSync(join(tmpdir(), 'harness-memory-seed-global-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, 'repo');
  const tempDir = join(home, 'tmp');
  const projectMemoryRoot = join(home, 'project-memory', 'projects', 'prj_test', 'agent-docs');
  mkdirSync(projectMemoryRoot, { recursive: true });
  const calls: string[][] = [];
  applyMemoryFixtureSeeds({
    globalMemory: 'seeded',
    projectMemory: 'experience-ready',
    context: { repo, tempDir, projectMemoryRoot },
    run: (argv) => {
      calls.push(argv);
      return { stdout: '{"reference":"memory:inputs/eval.md"}' };
    },
  });

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0]?.slice(0, 2), ['memory', 'reconcile-profile']);
  assert.ok(calls[0]?.includes('--payload-file'));
});
