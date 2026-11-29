import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import {
  checkEvalRunSchemaAdapterEnum,
  generateEvalRunSchemaAdapterEnum,
  rewriteEvalAdapterEnumSource,
} from '../../../../packages/evaluation/src/contracts/eval-run-schema.js';
import { evalAdapterEnum } from '../adapters/adapter-registry.js';

test('generate and check rewrite a drifted eval run schema from the registry', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-eval-schema-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'packages/evaluation/schemas'), { recursive: true });
  const path = join(root, 'packages/evaluation/schemas', 'run.schema.json');
  writeFileSync(
    path,
    `${JSON.stringify(
      {
        properties: {
          host: {
            properties: {
              adapter: { enum: ['only-codex'] },
            },
          },
        },
      },
      null,
      2,
    )}\n`,
  );

  const drifted = checkEvalRunSchemaAdapterEnum(root);
  assert.equal(drifted.ok, false);
  assert.deepEqual(drifted.expected, evalAdapterEnum());

  const generated = generateEvalRunSchemaAdapterEnum(root);
  assert.equal(generated.changed, true);
  assert.deepEqual(
    JSON.parse(readFileSync(path, 'utf8')).properties.host.properties.adapter.enum,
    evalAdapterEnum(),
  );
  assert.equal(checkEvalRunSchemaAdapterEnum(root).ok, true);

  const second = generateEvalRunSchemaAdapterEnum(root);
  assert.equal(second.changed, false);
});

test('rewriteEvalAdapterEnumSource preserves surrounding compact JSON text', () => {
  const source =
    '{\n  "host": {\n    "properties": {\n      "adapter": { "enum": ["only-codex"] },\n      "product": { "type": "string" }\n    }\n  }\n}\n';
  const rewritten = rewriteEvalAdapterEnumSource(source, evalAdapterEnum());
  assert.equal(
    rewritten.includes(`"adapter": { "enum": ${JSON.stringify([...evalAdapterEnum()])} }`),
    true,
  );
  assert.equal(rewritten.includes('"product": { "type": "string" }'), true);
  assert.equal(rewritten.includes('"only-codex"'), false);
});

test('rewrite fails closed when the adapter enum target is missing', () => {
  assert.throws(
    () => rewriteEvalAdapterEnumSource('{"properties":{}}'),
    /missing a host\.adapter\.enum array/,
  );
});

test('check and generate fail closed when the schema file is missing', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-eval-schema-missing-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));

  const missing = checkEvalRunSchemaAdapterEnum(root);
  assert.equal(missing.ok, false);
  assert.equal(missing.actual, undefined);
  assert.throws(
    () => generateEvalRunSchemaAdapterEnum(root),
    /packages\/evaluation\/schemas\/run\.schema\.json is missing/,
  );
});
