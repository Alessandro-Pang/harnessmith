import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished, test } from 'vitest';

test('architecture preflight normalizes Windows paths before applying command rules', async () => {
  const { normalizeArchitecturePath } = await import(
    '../../../../scripts/preflight/preflight-architecture.js'
  );

  assert.equal(normalizeArchitecturePath('commands\\memory-input.ts'), 'commands/memory-input.ts');
  assert.equal(normalizeArchitecturePath('commands/task.ts'), 'commands/task.ts');
});

test('architecture preflight catches module syntax missed by the legacy from regex', async () => {
  const fixtures = {
    'commands/export.ts': "export * from './sibling.js';\n",
    'commands/import.ts': "import { sibling } from './sibling.js';\n",
    'lib/dynamic.ts': "export const command = import('../commands/run.js');\n",
    'lib/export.ts': "export { run } from '../commands/run.js';\n",
    'lib/import-equals.ts': "import run = require('../commands/run.js');\n",
    'lib/side-effect.ts': "import '../commands/run.js';\n",
  };
  const legacyFromPattern = /from\s+['"]([^'"]+)['"]/;
  assert.deepEqual(
    Object.entries(fixtures)
      .filter(([, content]) => !legacyFromPattern.test(content))
      .map(([path]) => path),
    ['lib/dynamic.ts', 'lib/import-equals.ts', 'lib/side-effect.ts'],
  );
  const checker = join(
    import.meta.dirname,
    '..',
    '..',
    '..',
    '..',
    'scripts',
    'preflight',
    'preflight-architecture.ts',
  );
  assert.equal(existsSync(checker), true, 'preflight architecture checker must exist');
  const { checkArchitectureImports } = await import(
    '../../../../scripts/preflight/preflight-architecture.js'
  );
  const sourceRoot = mkdtempSync(join(tmpdir(), 'harness-preflight-architecture-'));
  onTestFinished(() => rmSync(sourceRoot, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(fixtures)) {
    const target = join(sourceRoot, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  const failures: string[] = [];

  checkArchitectureImports(sourceRoot, (condition, message) => {
    if (!condition) failures.push(message);
  });

  assert.equal(failures.length, Object.keys(fixtures).length);
  for (const path of Object.keys(fixtures))
    assert.ok(
      failures.some((message) => message.includes(path)),
      `missing violation for ${path}`,
    );
});

test('architecture preflight rejects direct filesystem mutation in typed work-state commands', async () => {
  const { checkArchitectureImports } = await import(
    '../../../../scripts/preflight/preflight-architecture.js'
  );
  const sourceRoot = mkdtempSync(join(tmpdir(), 'harness-work-state-architecture-'));
  onTestFinished(() => rmSync(sourceRoot, { recursive: true, force: true }));
  const fixtures = {
    'commands/memory-input.ts':
      "import { writeFileSync } from 'node:fs';\nexport const write = writeFileSync;\n",
    'commands/memory-profile.ts':
      "import fs from 'node:fs';\nexport const write = fs.writeFileSync;\n",
    'commands/task-checkpoint.ts':
      "import { renameSync } from 'node:fs';\nexport const move = renameSync;\n",
    'commands/task-verification.ts':
      "export async function write() { const fs = await import('node:fs/promises'); return fs.writeFile; }\n",
    'commands/memory/nested/input.ts':
      "import { mkdirSync } from 'node:fs';\nexport const make = mkdirSync;\n",
    'commands/backup/sync/apply.ts':
      "import { rmSync } from 'node:fs';\nexport const remove = rmSync;\n",
  };
  for (const [path, content] of Object.entries(fixtures)) {
    const target = join(sourceRoot, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  const failures: string[] = [];

  checkArchitectureImports(sourceRoot, (condition, message) => {
    if (!condition) failures.push(message);
  });

  assert.equal(failures.length, 6);
  assert.ok(failures.every((message) => message.includes('direct filesystem mutation')));
});

function architectureFailures(
  check: (sourceRoot: string, check: (condition: unknown, message: string) => void) => void,
  fixtures: Record<string, string>,
  prefix: string,
): string[] {
  const sourceRoot = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(sourceRoot, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(fixtures)) {
    const target = join(sourceRoot, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  const failures: string[] = [];
  check(sourceRoot, (condition, message) => {
    if (!condition) failures.push(message);
  });
  return failures;
}

test('architecture preflight requires the acceptance gate wherever the completion path lives', async () => {
  const { checkArchitectureImports } = await import(
    '../../../../scripts/preflight/preflight-architecture.js'
  );

  const failures = architectureFailures(
    checkArchitectureImports,
    {
      // A nested, renamed completion path must still be checked, and `==` with double quotes must
      // not read as a different comparison than the spelling the previous checker pinned.
      'commands/task/task.ts':
        "export function close(status: string) { if (status === 'complete') { assertTaskCanComplete(); } return checkpointTaskAtRoot(status); }\n",
      'commands/task/close.ts':
        'export function close(status: string) { if (status == "complete") return writeTask(status); }\n',
    },
    'harness-task-gate-architecture-',
  );

  assert.deepEqual(failures, [
    'commands/task/close.ts: task completion must call assertTaskCanComplete before persistence',
  ]);
});

test('architecture preflight recognizes completion constants in comparisons', async () => {
  const { checkArchitectureImports } = await import(
    '../../../../scripts/preflight/preflight-architecture.js'
  );
  const failures = architectureFailures(
    checkArchitectureImports,
    {
      'commands/task.ts':
        "const COMPLETE = 'complete'; export function close(status: string) { if (status === COMPLETE) return writeTask(status); } export function guarded() { assertTaskCanComplete(); }\n",
    },
    'harness-task-gate-constant-architecture-',
  );
  assert.deepEqual(failures, [
    'commands/task.ts: task completion must call assertTaskCanComplete before persistence',
  ]);
});

test('architecture preflight fails closed when the source root has no sources', async () => {
  const { checkArchitectureImports } = await import(
    '../../../../scripts/preflight/preflight-architecture.js'
  );

  let root = '';
  const failures = architectureFailures(
    (sourceRoot, check) => {
      root = sourceRoot;
      checkArchitectureImports(sourceRoot, check);
    },
    {},
    'harness-empty-architecture-',
  );

  assert.deepEqual(failures, [`${root}: architecture check found no lib or commands sources`]);
});

test('a command may import its own modules but not another command directory', async () => {
  const { checkArchitectureImports } = await import(
    '../../../../scripts/preflight/preflight-architecture.js'
  );

  const failures = architectureFailures(
    checkArchitectureImports,
    {
      'commands/bootstrap/bootstrap.ts':
        "import { route } from './bootstrap-route.js';\nexport const run = route;\n",
      'commands/bootstrap/bootstrap-route.ts': 'export const route = 1;\n',
      'commands/task/task.ts':
        "import { route } from '../bootstrap/bootstrap-route.js';\nexport function close(status: string) { if (status === 'complete') { assertTaskCanComplete(); } return checkpointTaskAtRoot(route); }\n",
    },
    'harness-command-unit-architecture-',
  );

  assert.deepEqual(failures, [
    'commands/task/task.ts: commands must not import sibling commands: ../bootstrap/bootstrap-route.js',
  ]);
});

test('shared package cannot depend on CLI, Harness, or source files outside its root', async () => {
  const architecture = await import(
    '../../../../scripts/preflight/preflight-shared-architecture.js'
  );
  assert.equal(typeof architecture.checkSharedPackageImports, 'function');
  const failures = architectureFailures(
    architecture.checkSharedPackageImports,
    {
      'filesystem/valid.ts':
        "import { sha256Hex } from '../sha256.js'; export const hash = sha256Hex;\n",
      'filesystem/escape.ts':
        "import { run } from '../../cli/src/cli.js'; export const invalid = run;\n",
      'cli.ts': "import { run } from '@kyrbis/cli'; export const invalid = run;\n",
    },
    'harness-shared-boundary-',
  );

  assert.equal(failures.length, 2);
  assert.ok(failures.some((message) => message.includes('filesystem/escape.ts')));
  assert.ok(failures.some((message) => message.includes('@kyrbis/cli')));
});

test('shared package manifest cannot declare a reverse workspace dependency', async () => {
  const architecture = await import(
    '../../../../scripts/preflight/preflight-shared-architecture.js'
  );
  assert.equal(typeof architecture.checkSharedPackageManifest, 'function');
  const root = mkdtempSync(join(tmpdir(), 'harness-shared-manifest-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const manifest = join(root, 'package.json');
  writeFileSync(manifest, JSON.stringify({ devDependencies: { '@kyrbis/krx': 'workspace:*' } }));
  const failures: string[] = [];

  architecture.checkSharedPackageManifest(manifest, (condition, message) => {
    if (!condition) failures.push(message);
  });

  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? '', /@kyrbis\/krx/);
});

test('area boundary check freezes the cross-area import graph', async () => {
  const { checkAreaImportEdges } = await import(
    '../../../../scripts/preflight/preflight-architecture.js'
  );

  const failures = architectureFailures(
    (sourceRoot, check) => checkAreaImportEdges(sourceRoot, ['status -> shared'], check),
    {
      'installation/install.ts':
        "import { note } from '../status/status.js';\nexport const a = note;\n",
      'status/status.ts': 'export const note = 1;\n',
    },
    'harness-area-edges-',
  );

  assert.deepEqual(
    failures.map((message) => message.split(': ').slice(1).join(': ')),
    [
      'undeclared cross-area import: installation -> status',
      'declared cross-area import no longer exists: status -> shared',
    ],
  );
});

test('area boundary rejects a newly introduced cycle between independent areas', async () => {
  const { checkAreaImportCycles } = await import(
    '../../../../scripts/preflight/preflight-architecture-cycles.js'
  );
  const failures = architectureFailures(
    (sourceRoot, check) => checkAreaImportCycles(sourceRoot, check),
    {
      'alpha/alpha.ts': "import { beta } from '../beta/beta.js'; export const value = beta;\n",
      'beta/beta.ts': "import { alpha } from '../alpha/alpha.js'; export const value = alpha;\n",
    },
    'harness-area-cycle-architecture-',
  );

  assert.equal(failures.length, 1);
  assert.ok(failures[0]?.endsWith('cross-area cycle: alpha -> beta'));
});

test('area boundary rejects a cycle spanning multiple areas', async () => {
  const { checkAreaImportCycles } = await import(
    '../../../../scripts/preflight/preflight-architecture-cycles.js'
  );
  const failures = architectureFailures(
    (sourceRoot, check) => checkAreaImportCycles(sourceRoot, check),
    {
      'alpha/alpha.ts': "import { beta } from '../beta/beta.js'; export const value = beta;\n",
      'beta/beta.ts': "import { alpha } from '../alpha/alpha.js'; export const value = alpha;\n",
      'gamma/gamma.ts': "import { alpha } from '../alpha/alpha.js'; export const value = alpha;\n",
      'alpha/bridge.ts': "import { gamma } from '../gamma/gamma.js'; export const value = gamma;\n",
    },
    'harness-area-cycle-merge-architecture-',
  );

  assert.equal(failures.length, 1);
  assert.ok(failures[0]?.endsWith('cross-area cycle: alpha -> beta -> gamma'));
});

test('architecture preflight fails when no command calls the completion gate at all', async () => {
  const { checkArchitectureImports } = await import(
    '../../../../scripts/preflight/preflight-architecture.js'
  );

  const failures = architectureFailures(
    checkArchitectureImports,
    {
      'commands/report.ts': 'export function close(status: string) { return writeTask(status); }\n',
    },
    'harness-task-gate-missing-',
  );

  assert.deepEqual(failures, [
    'commands: no command calls the task completion gate assertTaskCanComplete',
  ]);
});

test('an undeclared hooks cross-area edge is rejected against the real CLI graph', async () => {
  const { checkAreaImportEdges, declaredCliAreaImports } = await import(
    '../../../../scripts/preflight/preflight-architecture.js'
  );
  const failures = architectureFailures(
    (sourceRoot, check) => checkAreaImportEdges(sourceRoot, declaredCliAreaImports, check),
    {
      'hooks/codex-hook.ts':
        "import { note } from '../status/status.js';\nexport const hook = note;\n",
      'status/status.ts': 'export const note = 1;\n',
    },
    'kyrbis-hooks-undeclared-edge-',
  );
  assert.ok(
    failures.some((message) => message.includes('undeclared cross-area import: hooks -> status')),
    `expected undeclared hooks -> status edge, got: ${failures.join('; ')}`,
  );
});

test('the declared hooks edges are accepted by the real CLI graph', async () => {
  const { checkAreaImportEdges, declaredCliAreaImports } = await import(
    '../../../../scripts/preflight/preflight-architecture.js'
  );
  const failures = architectureFailures(
    (sourceRoot, check) => checkAreaImportEdges(sourceRoot, declaredCliAreaImports, check),
    {
      'hooks/codex-hook.ts':
        "import { lock } from '../installation/operation-lock.js';\nexport const hook = lock;\n",
      'installation/operation-lock.ts': 'export const lock = 1;\n',
    },
    'kyrbis-hooks-declared-edge-',
  );
  assert.ok(
    !failures.some((message) =>
      message.includes('undeclared cross-area import: hooks -> installation'),
    ),
    `declared hooks -> installation must not be flagged, got: ${failures.join('; ')}`,
  );
});

test('a memory/search/task/workspace cross-area cycle is rejected', async () => {
  const { checkAreaImportCycles } = await import(
    '../../../../scripts/preflight/preflight-architecture-cycles.js'
  );
  const failures = architectureFailures(
    (sourceRoot, check) => checkAreaImportCycles(sourceRoot, check),
    {
      'memory/memory.ts': "import { s } from '../search/search.js'; export const m = s;\n",
      'search/search.ts': "import { t } from '../task/task.js'; export const s = t;\n",
      'task/task.ts': "import { w } from '../workspace/workspace.js'; export const t = w;\n",
      'workspace/workspace.ts': "import { m } from '../memory/memory.js'; export const w = m;\n",
    },
    'kyrbis-memory-cycle-',
  );
  assert.equal(failures.length, 1);
  assert.ok(failures[0]?.endsWith('cross-area cycle: memory -> search -> task -> workspace'));
});
