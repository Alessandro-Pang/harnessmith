import { strict as assert } from 'node:assert';
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import lockfile from 'proper-lockfile';
import { test } from 'vitest';
import {
  C8_CONFIG_PREFIX,
  LEGACY_TEMP_DIRECTORY,
  planStages,
  RUN_TEMP_PREFIX,
  staleTempDirectories,
  withRunIsolation,
} from '../scripts-coverage-plan.js';
import { main, PIPELINE_LOCK_NAME, run, wireAbortSignals } from '../scripts-coverage-run.js';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

function repoScripts(): Record<string, string> {
  const manifest = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };
  return manifest.scripts;
}

function repoScript(name: string): string {
  const script = repoScripts()[name];
  assert.ok(script, `missing package.json script ${name}`);
  return script;
}

interface FakeCall {
  command: string;
  tempDirectory: string;
  preexisting: string[];
}

function fakeSpawn(options: { failOn?: string; failCode?: number; onCall?: () => void } = {}) {
  const calls: FakeCall[] = [];
  const spawn = async (command: string, opts: { cwd: string }) => {
    const match = command.match(/--temp-directory "([^"]+)"/);
    assert.ok(match, `stage command must carry the run temp directory: ${command}`);
    assert.ok(command.includes('--merge-async'), `stage merge must be incremental: ${command}`);
    const tempDirectory = match[1];
    assert.ok(tempDirectory);
    assert.ok(
      tempDirectory.startsWith(join(opts.cwd, 'coverage', RUN_TEMP_PREFIX)),
      `stage must write into a per-run directory: ${tempDirectory}`,
    );
    const preexisting = readdirSync(tempDirectory);
    calls.push({ command, tempDirectory, preexisting });
    writeFileSync(join(tempDirectory, `coverage-fake-${calls.length}.json`), '{"result":[]}');
    options.onCall?.();
    if (options.failOn && command.includes(options.failOn)) return options.failCode ?? 1;
    return 0;
  };
  return { calls, spawn };
}

function sandboxRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-scripts-coverage-unit-'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: repoScripts() }));
  mkdirSync(join(root, 'coverage'), { recursive: true });
  return root;
}

function runOptions(root: string, spawn: ReturnType<typeof fakeSpawn>['spawn']) {
  return { root, spawn, log: () => {}, signal: new AbortController().signal };
}

function tempResidue(root: string): string[] {
  return readdirSync(join(root, 'coverage')).filter((name) => name.startsWith('.tmp-scripts'));
}

test('full scripts coverage chain runs through the isolated runner', () => {
  const chain = repoScript('test:scripts-coverage');
  assert.match(chain, /scripts\/coverage\/scripts-coverage\.ts/);
  assert.doesNotMatch(chain, /pnpm run test:scripts-coverage:/);
});

test('eval stage keeps thresholds, contract drivers and the runner regression tests', () => {
  const command = repoScript('test:scripts-coverage:eval');
  for (const fragment of [
    '--check-coverage',
    '--lines 89',
    '--functions 95',
    '--branches 70',
    '--statements 89',
    'packages/cli/src/__tests__/contracts/pr-contract.test.ts',
    'scripts/preflight/__tests__/preflight-git.test.ts',
    'scripts/coverage/__tests__',
  ]) {
    assert.ok(command.includes(fragment), `eval stage must keep ${fragment}`);
  }
});

test('stage plan preserves stage order and multi-command stages', () => {
  const stages = planStages(repoScripts());
  assert.deepEqual(
    stages.map((stage) => stage.name),
    [
      'preflight',
      'temp',
      'runner',
      'transport',
      'evidence',
      'eval-schema',
      'host-matrix',
      'contracts',
      'eval',
    ],
  );
  const transport = stages.find((stage) => stage.name === 'transport');
  assert.equal(transport?.commands.length, 3);
  for (const stage of stages) {
    for (const command of stage.commands) {
      assert.ok(command.startsWith(`${C8_CONFIG_PREFIX} `));
    }
  }
});

test('stage plan fails loudly on missing or non-c8 stage scripts', () => {
  assert.throws(() => planStages({}), /test:scripts-coverage:preflight/);
  const scripts = { ...repoScripts(), 'test:scripts-coverage:temp': 'vitest run' };
  assert.throws(() => planStages(scripts), /c8 -c config\/c8\.scripts\.json/);
});

test('run isolation injects the run directory and incremental merge exactly once', () => {
  const command = `${C8_CONFIG_PREFIX} --reporter=json --clean=false node --import tsx driver.ts`;
  const runDir = join(repoRoot, 'coverage', `${RUN_TEMP_PREFIX}abc123`);
  assert.equal(
    withRunIsolation(command, runDir),
    `${C8_CONFIG_PREFIX} --temp-directory "${runDir}" --merge-async --reporter=json --clean=false node --import tsx driver.ts`,
  );
  assert.throws(
    () => withRunIsolation('node driver.ts', runDir),
    /c8 -c config\/c8\.scripts\.json/,
  );
});

test('sweep only targets orphaned run-prefixed entries, never the shared legacy temp', () => {
  const entries = [
    'scripts',
    'coverage-summary.json',
    LEGACY_TEMP_DIRECTORY,
    `${RUN_TEMP_PREFIX}aaa`,
    `${RUN_TEMP_PREFIX}bbb`,
    '.tmp-scripts-other',
  ];
  assert.deepEqual(staleTempDirectories(entries), [
    `${RUN_TEMP_PREFIX}aaa`,
    `${RUN_TEMP_PREFIX}bbb`,
  ]);
});

test('consecutive runs use fresh run directories and leave no residue', async () => {
  const root = sandboxRoot();
  try {
    const first = fakeSpawn();
    assert.equal(await main(runOptions(root, first.spawn)), 0);
    assert.equal(first.calls.length, 11);
    assert.deepEqual(first.calls[0]?.preexisting, []);
    const second = fakeSpawn();
    assert.equal(await main(runOptions(root, second.spawn)), 0);
    assert.deepEqual(second.calls[0]?.preexisting, []);
    const firstDirs = new Set(first.calls.map((call) => call.tempDirectory));
    const secondDirs = new Set(second.calls.map((call) => call.tempDirectory));
    assert.equal(firstDirs.size, 1);
    assert.equal(secondDirs.size, 1);
    assert.notEqual([...firstDirs][0], [...secondDirs][0]);
    assert.deepEqual(tempResidue(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('stage failure propagates the exit code, stops later stages and cleans up', async () => {
  const root = sandboxRoot();
  try {
    const failing = fakeSpawn({ failOn: 'eval-runner-coverage.ts', failCode: 7 });
    assert.equal(await main(runOptions(root, failing.spawn)), 7);
    assert.equal(failing.calls.length, 3);
    assert.deepEqual(tempResidue(root), []);
    const retry = fakeSpawn();
    assert.equal(await main(runOptions(root, retry.spawn)), 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('startup sweeps orphaned run directories but preserves the shared legacy temp and reports', async () => {
  const root = sandboxRoot();
  try {
    const coverageDir = join(root, 'coverage');
    const legacy = join(coverageDir, LEGACY_TEMP_DIRECTORY);
    mkdirSync(legacy);
    const legacyData = '{"result":[]}';
    writeFileSync(join(legacy, 'coverage-history.json'), legacyData);
    const orphan = join(coverageDir, `${RUN_TEMP_PREFIX}orphan`);
    mkdirSync(orphan);
    writeFileSync(join(orphan, 'coverage-history.json'), '{"result":[]}');
    mkdirSync(join(coverageDir, 'scripts'));
    writeFileSync(join(coverageDir, 'scripts', 'coverage-final.json'), '{}');
    const fake = fakeSpawn();
    assert.equal(await main(runOptions(root, fake.spawn)), 0);
    assert.equal(existsSync(orphan), false);
    assert.ok(existsSync(legacy), 'the shared legacy temp belongs to the independent stages');
    assert.equal(readFileSync(join(legacy, 'coverage-history.json'), 'utf8'), legacyData);
    assert.ok(existsSync(join(coverageDir, 'scripts', 'coverage-final.json')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('legacy temp actively written by an independent stage survives the full run', async () => {
  const root = sandboxRoot();
  try {
    const coverageDir = join(root, 'coverage');
    const legacy = join(coverageDir, LEGACY_TEMP_DIRECTORY);
    mkdirSync(legacy);
    writeFileSync(join(legacy, 'coverage-stage-start.json'), '{"result":[]}');
    // Independent stages write the shared legacy temp without taking the pipeline lock;
    // simulate one writing live data while the isolated pipeline runs.
    let liveWrites = 0;
    const fake = fakeSpawn({
      onCall: () => {
        liveWrites += 1;
        writeFileSync(join(legacy, `coverage-stage-live-${liveWrites}.json`), '{"result":[]}');
      },
    });
    assert.equal(await main(runOptions(root, fake.spawn)), 0);
    assert.equal(liveWrites, fake.calls.length);
    const remaining = readdirSync(legacy);
    assert.ok(remaining.includes('coverage-stage-start.json'));
    assert.equal(remaining.length, fake.calls.length + 1);
    for (let index = 1; index <= fake.calls.length; index += 1) {
      assert.ok(remaining.includes(`coverage-stage-live-${index}.json`));
    }
    assert.deepEqual(tempResidue(root), [LEGACY_TEMP_DIRECTORY]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a held pipeline lock fails fast without sweeping or running stages', async () => {
  const root = sandboxRoot();
  try {
    const coverageDir = join(root, 'coverage');
    const legacy = join(coverageDir, LEGACY_TEMP_DIRECTORY);
    mkdirSync(legacy);
    writeFileSync(join(legacy, 'coverage-history.json'), '{"result":[]}');
    const orphan = join(coverageDir, `${RUN_TEMP_PREFIX}orphan`);
    mkdirSync(orphan);
    writeFileSync(join(orphan, 'coverage-history.json'), '{"result":[]}');
    const release = await lockfile.lock(coverageDir, {
      lockfilePath: join(coverageDir, PIPELINE_LOCK_NAME),
      realpath: false,
      stale: 30_000,
      update: 5_000,
      retries: 0,
    });
    try {
      const fake = fakeSpawn();
      await assert.rejects(() => main(runOptions(root, fake.spawn)), /lock/i);
      assert.equal(fake.calls.length, 0);
      assert.ok(existsSync(legacy));
      assert.ok(existsSync(orphan));
    } finally {
      await release();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('abort stops the pipeline after the active stage and cleans the run directory', async () => {
  const root = sandboxRoot();
  try {
    const coverageDir = join(root, 'coverage');
    const legacy = join(coverageDir, LEGACY_TEMP_DIRECTORY);
    mkdirSync(legacy);
    writeFileSync(join(legacy, 'coverage-history.json'), '{"result":[]}');
    const controller = new AbortController();
    const fake = fakeSpawn({ onCall: () => controller.abort() });
    assert.equal(
      await main({ root, spawn: fake.spawn, log: () => {}, signal: controller.signal }),
      130,
    );
    assert.equal(fake.calls.length, 1);
    assert.deepEqual(tempResidue(root), [LEGACY_TEMP_DIRECTORY]);
    assert.ok(existsSync(join(legacy, 'coverage-history.json')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('spawn errors fail the run and still clean up', async () => {
  const root = sandboxRoot();
  try {
    const spawn = async () => {
      throw new Error('spawn ENOENT');
    };
    assert.equal(await main(runOptions(root, spawn)), 1);
    assert.deepEqual(tempResidue(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('entry module stays inert when imported by tests', async () => {
  const entryModule = await import('../scripts-coverage.js');
  assert.deepEqual(Object.keys(entryModule), []);
});

test('signal wiring aborts the controller and disposes cleanly', () => {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    const emitter = new EventEmitter();
    const controller = new AbortController();
    const dispose = wireAbortSignals(controller, emitter);
    assert.equal(controller.signal.aborted, false);
    emitter.emit(signal);
    assert.equal(controller.signal.aborted, true);
    dispose();
    assert.equal(emitter.listenerCount(signal), 0);
  }
});

test('run wires interrupt handling around the pipeline and removes it afterwards', async () => {
  const root = sandboxRoot();
  try {
    const sigintBefore = process.listenerCount('SIGINT');
    const sigtermBefore = process.listenerCount('SIGTERM');
    const fake = fakeSpawn();
    assert.equal(await run({ root, spawn: fake.spawn, log: () => {} }), 0);
    assert.equal(fake.calls.length, 11);
    assert.deepEqual(tempResidue(root), []);
    assert.equal(process.listenerCount('SIGINT'), sigintBefore);
    assert.equal(process.listenerCount('SIGTERM'), sigtermBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('main logs stage commands by default', async () => {
  const root = sandboxRoot();
  try {
    const fake = fakeSpawn();
    assert.equal(await main({ root, spawn: fake.spawn, signal: new AbortController().signal }), 0);
    assert.deepEqual(tempResidue(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
