// Direct-execution c8 coverage for the schema CLI; run generation in an isolated temporary root.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evalAdapterEnum } from '@kyrbis/cli/internal/adapter-registry';
import {
  checkEvalRunSchemaAdapterEnum,
  evalAdapterEnumsMatch,
  evalRunSchemaPath,
  generateEvalRunSchemaAdapterEnum,
  rewriteEvalAdapterEnumSource,
} from '../contracts/eval-run-schema.js';

const repositoryRoot = dirname(dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url))))));
const entry = join(
  repositoryRoot,
  'packages',
  'evaluation',
  'src',
  'contracts',
  'eval-run-schema.ts',
);
const expected = evalAdapterEnum();

function runCli(args: string[]) {
  return spawnSync(process.execPath, ['--import', 'tsx', entry, ...args], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    env: process.env,
  });
}

assert.ok(
  evalRunSchemaPath(repositoryRoot)
    .replace(/\\/g, '/')
    .endsWith('packages/evaluation/schemas/run.schema.json'),
);
assert.equal(checkEvalRunSchemaAdapterEnum(repositoryRoot).ok, true);
assert.equal(evalAdapterEnumsMatch(expected, expected), true);
assert.equal(evalAdapterEnumsMatch(['codex'], expected), false);
assert.equal(evalAdapterEnumsMatch('bad', expected), false);

assert.throws(
  () => rewriteEvalAdapterEnumSource('{"no":"enum"}'),
  /missing a host\.adapter\.enum array/,
);

const okCheck = runCli(['check', `--root=${repositoryRoot}`]);
assert.equal(okCheck.status, 0, okCheck.stderr);
assert.match(okCheck.stdout, /matches adapter registry/);

const generationRoot = mkdtempSync(join(tmpdir(), 'kyrbis-eval-schema-generation-'));
try {
  mkdirSync(join(generationRoot, 'packages/evaluation', 'schemas'), { recursive: true });
  writeFileSync(
    join(generationRoot, 'packages/evaluation', 'schemas', 'run.schema.json'),
    readFileSync(join(repositoryRoot, 'packages/evaluation', 'schemas', 'run.schema.json')),
  );
  const okGenerate = runCli(['generate', `--root=${generationRoot}`]);
  assert.equal(okGenerate.status, 0, okGenerate.stderr);
  assert.match(okGenerate.stdout, /Unchanged/);
} finally {
  rmSync(generationRoot, { recursive: true, force: true });
}

const root = mkdtempSync(join(tmpdir(), 'kyrbis-eval-schema-coverage-'));
try {
  assert.equal(checkEvalRunSchemaAdapterEnum(root).ok, false);
  assert.throws(
    () => generateEvalRunSchemaAdapterEnum(root),
    /packages\/evaluation\/schemas\/run\.schema\.json is missing/,
  );
  const missingGenerate = runCli(['generate', `--root=${root}`]);
  assert.equal(missingGenerate.status, 1);
  assert.match(
    missingGenerate.stderr,
    /packages\/evaluation\/schemas\/run\.schema\.json is missing/,
  );

  mkdirSync(join(root, 'packages/evaluation', 'schemas'), { recursive: true });
  const path = join(root, 'packages/evaluation', 'schemas', 'run.schema.json');
  writeFileSync(
    path,
    '{\n  "properties": {\n    "host": {\n      "properties": {\n        "adapter": { "enum": ["only-codex"] },\n        "product": { "type": "string" }\n      }\n    }\n  }\n}\n',
  );
  assert.equal(checkEvalRunSchemaAdapterEnum(root).ok, false);
  const driftedCheck = runCli(['check', `--root=${root}`]);
  assert.equal(driftedCheck.status, 1);
  assert.match(driftedCheck.stderr, /must match adapter registry/);

  const generated = generateEvalRunSchemaAdapterEnum(root);
  assert.equal(generated.changed, true);
  assert.deepEqual(
    JSON.parse(readFileSync(path, 'utf8')).properties.host.properties.adapter.enum,
    expected,
  );
  assert.match(readFileSync(path, 'utf8'), /"product": \{ "type": "string" \}/);

  writeFileSync(
    path,
    '{\n  "properties": {\n    "host": {\n      "properties": {\n        "adapter": { "enum": ["only-codex"] }\n      }\n    }\n  }\n}\n',
  );
  const updated = runCli(['generate', `--root=${root}`]);
  assert.equal(updated.status, 0, updated.stderr);
  assert.match(updated.stdout, /Updated/);
  assert.equal(generateEvalRunSchemaAdapterEnum(root).changed, false);
  assert.equal(checkEvalRunSchemaAdapterEnum(root).ok, true);
} finally {
  rmSync(root, { recursive: true, force: true });
}
