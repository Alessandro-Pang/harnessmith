import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { onTestFinished, test } from 'vitest';

function fixtureSources(prefix: string, files: Record<string, string>): string {
  const sourceRoot = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(sourceRoot, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    const target = join(sourceRoot, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return sourceRoot;
}

function collect(
  check: (sourceRoot: string, check: (condition: unknown, message: string) => void) => void,
  sourceRoot: string,
): string[] {
  const failures: string[] = [];
  check(sourceRoot, (condition, message) => {
    if (!condition) failures.push(message);
  });
  return failures;
}

test('schema 2 purity rejects a legacy Markdown reader/writer import in a storage unit', async () => {
  const { checkSchema2MemoryPurity } = await import(
    '../../../../scripts/preflight/preflight-schema-contract.js'
  );
  const sourceRoot = fixtureSources('kyrbis-purity-negative-', {
    'lib/memory/storage/legacy-leak.ts':
      "import { parseFrontmatter } from '../../contract/frontmatter.js';\nexport const leak = parseFrontmatter;\n",
  });
  const failures = collect(checkSchema2MemoryPurity, sourceRoot);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? '', /legacy Markdown reader\/writer/);
  assert.match(failures[0] ?? '', /lib\/memory\/storage\/legacy-leak\.ts/);
});

test('schema 2 purity rejects a legacy memory-write import in a lifecycle unit', async () => {
  const { checkSchema2MemoryPurity } = await import(
    '../../../../scripts/preflight/preflight-schema-contract.js'
  );
  const sourceRoot = fixtureSources('kyrbis-purity-lifecycle-', {
    'lib/memory/lifecycle/document-lifecycle.ts':
      "import { writeValidated } from '../core/memory-write.js';\nexport const leak = writeValidated;\n",
  });
  const failures = collect(checkSchema2MemoryPurity, sourceRoot);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? '', /legacy Markdown reader\/writer/);
});

test('schema 2 purity passes a clean storage unit and fails closed on an empty root', async () => {
  const { checkSchema2MemoryPurity } = await import(
    '../../../../scripts/preflight/preflight-schema-contract.js'
  );
  const clean = fixtureSources('kyrbis-purity-clean-', {
    'lib/memory/storage/clean.ts':
      "import { sha256Text } from './canonical-json.js';\nexport const ok = sha256Text;\n",
  });
  assert.deepEqual(collect(checkSchema2MemoryPurity, clean), []);
  const empty = fixtureSources('kyrbis-purity-empty-', {});
  const failures = collect(checkSchema2MemoryPurity, empty);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? '', /found no sources/);
});

test('command registration rejects an unregistered command implementation', async () => {
  const { checkCommandRegistration } = await import(
    '../../../../scripts/preflight/preflight-schema-contract.js'
  );
  const sourceRoot = fixtureSources('kyrbis-registration-negative-', {
    'cli.ts': "import { run } from './commands/registered.js';\nexport const main = run;\n",
    'commands/registered.ts': 'export const run = 1;\n',
    'commands/orphan.ts': 'export const dead = 2;\n',
  });
  const failures = collect(checkCommandRegistration, sourceRoot);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? '', /commands\/orphan\.ts/);
  assert.match(failures[0] ?? '', /not registered from the CLI entry/);
});

test('command registration accepts a fully reachable command graph', async () => {
  const { checkCommandRegistration } = await import(
    '../../../../scripts/preflight/preflight-schema-contract.js'
  );
  const sourceRoot = fixtureSources('kyrbis-registration-positive-', {
    'cli.ts': "import { run } from './commands/registered.js';\nexport const main = run;\n",
    'commands/registered.ts': "import { helper } from './helper.js';\nexport const run = helper;\n",
    'commands/helper.ts': 'export const helper = 1;\n',
  });
  assert.deepEqual(collect(checkCommandRegistration, sourceRoot), []);
});
