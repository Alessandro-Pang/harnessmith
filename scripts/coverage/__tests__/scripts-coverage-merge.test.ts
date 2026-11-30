import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'vitest';
import { LEGACY_TEMP_DIRECTORY, RUN_TEMP_PREFIX } from '../scripts-coverage-plan.js';
import { main } from '../scripts-coverage-run.js';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const c8Bin = join(repoRoot, 'node_modules', 'c8', 'bin', 'c8.js');

function c8Env(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.NODE_V8_COVERAGE;
  return env;
}

function runC8(args: string[], cwd: string): void {
  const result = spawnSync(process.execPath, [c8Bin, ...args], {
    cwd,
    encoding: 'utf8',
    env: c8Env(),
  });
  assert.equal(result.status, 0, `c8 ${args.join(' ')} failed: ${result.stderr}`);
}

function writeSource(root: string, name: string): string {
  mkdirSync(join(root, 'src'), { recursive: true });
  const file = join(root, 'src', name);
  const fn = name.replace('.js', '');
  writeFileSync(file, `function ${fn}() { return 1; }\n${fn}();\n`);
  return file;
}

function writeV8Coverage(dir: string, sourceFile: string, marker: string, count = 1): void {
  const size = Buffer.byteLength(readFileSync(sourceFile, 'utf8'));
  const report = {
    result: [
      {
        scriptId: '1',
        url: pathToFileURL(sourceFile).href,
        functions: [
          {
            functionName: 'top',
            ranges: [{ startOffset: 0, endOffset: size, count }],
            isBlockCoverage: true,
          },
        ],
      },
    ],
    'source-map-cache': {},
  };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `coverage-${marker}.json`), JSON.stringify(report));
}

function readReport(outDir: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(outDir, 'coverage-final.json'), 'utf8')) as Record<
    string,
    unknown
  >;
}

function reportArgs(tempDir: string, outDir: string, extra: string[] = []): string[] {
  return [
    'report',
    '--temp-directory',
    tempDir,
    '--reports-dir',
    outDir,
    '--reporter=json',
    '--include',
    'src/**',
    ...extra,
  ];
}

test('c8 merges every file in the temp directory, so shared history leaks into the report', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-c8-merge-leak-'));
  try {
    const current = writeSource(root, 'current.js');
    const history = writeSource(root, 'history.js');
    const shared = join(root, 'shared');
    writeV8Coverage(shared, current, 'current');
    writeV8Coverage(shared, history, 'history');
    const out = join(root, 'out');
    runC8(reportArgs(shared, out), root);
    const report = readReport(out);
    assert.ok(report[current], 'current run coverage must be present');
    assert.ok(report[history], 'documents the bug: shared temp history is merged too');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a per-run temp directory keeps history out of the merge', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-c8-merge-isolated-'));
  try {
    const current = writeSource(root, 'current.js');
    const history = writeSource(root, 'history.js');
    const historyDir = join(root, 'history');
    writeV8Coverage(historyDir, history, 'history');
    const runDir = join(root, 'run');
    writeV8Coverage(runDir, current, 'current');
    const out = join(root, 'out');
    runC8(reportArgs(runDir, out), root);
    const report = readReport(out);
    assert.ok(report[current]);
    assert.equal(report[history], undefined, 'history outside the run directory must not merge');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('incremental merge matches the synchronous merge result', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-c8-merge-async-'));
  try {
    const current = writeSource(root, 'current.js');
    const other = writeSource(root, 'other.js');
    const temp = join(root, 'temp');
    writeV8Coverage(temp, current, 'a', 1);
    writeV8Coverage(temp, current, 'b', 2);
    writeV8Coverage(temp, other, 'c', 3);
    const syncOut = join(root, 'sync');
    const asyncOut = join(root, 'async');
    runC8(reportArgs(temp, syncOut), root);
    runC8(reportArgs(temp, asyncOut, ['--merge-async']), root);
    assert.deepEqual(readReport(asyncOut), readReport(syncOut));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('full runner pipeline stays bounded across repeated runs with real c8', async () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-c8-pipeline-'));
  try {
    const stageCommand =
      'c8 -c config/c8.scripts.json --reporter=json node -e "require(\'./src/current.js\')"';
    const scripts: Record<string, string> = {};
    for (const name of [
      'preflight',
      'temp',
      'runner',
      'transport',
      'evidence',
      'eval-schema',
      'host-matrix',
      'contracts',
    ]) {
      scripts[`test:scripts-coverage:${name}`] = stageCommand;
    }
    scripts['test:scripts-coverage:eval'] =
      'c8 -c config/c8.scripts.json --reporter=json --check-coverage --lines 89 --functions 95 --branches 70 --statements 89 node -e "require(\'./src/current.js\')"';
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts }));
    mkdirSync(join(root, 'config'), { recursive: true });
    writeFileSync(
      join(root, 'config', 'c8.scripts.json'),
      JSON.stringify({
        all: false,
        include: ['src/**/*.js'],
        'reports-dir': 'coverage/scripts',
        'temp-directory': 'coverage/.tmp-scripts',
      }),
    );
    const current = writeSource(root, 'current.js');
    const history = writeSource(root, 'history.js');
    symlinkSync(join(repoRoot, 'node_modules'), join(root, 'node_modules'), 'dir');
    const legacy = join(root, 'coverage', LEGACY_TEMP_DIRECTORY);
    writeV8Coverage(legacy, history, 'history');
    const options = {
      root,
      log: () => {},
      signal: new AbortController().signal,
    };
    assert.equal(await main(options), 0);
    assert.ok(existsSync(legacy), 'the shared legacy temp belongs to independent stages');
    assert.ok(
      existsSync(join(legacy, 'coverage-history.json')),
      'legacy data must survive the full run byte-for-byte',
    );
    const first = readReport(join(root, 'coverage', 'scripts'));
    assert.ok(first[current], 'real stage coverage must flow through the run directory');
    assert.equal(first[history], undefined, 'history must never enter the merge');
    assert.deepEqual(
      readdirSync(join(root, 'coverage')).filter((name) => name.startsWith(RUN_TEMP_PREFIX)),
      [],
    );
    writeV8Coverage(legacy, history, 'history-again');
    assert.equal(await main(options), 0);
    const second = readReport(join(root, 'coverage', 'scripts'));
    assert.deepEqual(second, first, 'repeated runs must produce identical bounded results');
    assert.ok(existsSync(join(legacy, 'coverage-history-again.json')));
    assert.deepEqual(
      readdirSync(join(root, 'coverage')).filter((name) => name.startsWith(RUN_TEMP_PREFIX)),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
