import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import {
  type CommandPayloadSchema,
  executeCommandPayload,
  resolveCommandPayload,
} from '../lib/filesystem/command-payload.js';

const schema: CommandPayloadSchema = {
  fields: { name: 'string', count: 'number', force: 'boolean', tags: 'string[]', mode: 'string' },
  values: { mode: ['fast', 'safe'] },
  required: ['name'],
  exactlyOne: [['count', 'tags']],
  aliases: { n: 'name' },
};

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'krx-command-payload-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function payloadFile(root: string, value: unknown): string {
  const path = join(root, 'payload.json');
  writeFileSync(path, JSON.stringify(value));
  return path;
}

test('inline options resolve aliases, required fields and exactly-one groups', () => {
  const resolved = resolveCommandPayload<{ name: string; count: number }>(
    'demo',
    { n: 'aliased', count: 2, json: true },
    schema,
  );
  assert.equal(resolved.name, 'aliased');
  assert.equal(resolved.count, 2);
  assert.equal(resolved.json, true);

  assert.throws(
    () => resolveCommandPayload('demo', { count: 1 }, schema),
    /requires payload option name/,
  );
  assert.throws(
    () => resolveCommandPayload('demo', { name: 'x' }, schema),
    /exactly one of count, tags/,
  );
  assert.throws(
    () => resolveCommandPayload('demo', { name: 'x', count: 1, tags: ['a'] }, schema),
    /exactly one of count, tags/,
  );
  assert.throws(
    () => resolveCommandPayload('demo', { name: 'x', count: 1, mode: 'bogus' }, schema),
    /must be one of fast, safe/,
  );
  assert.doesNotThrow(() =>
    resolveCommandPayload('demo', { name: 'x', count: 1, mode: 'safe' }, schema),
  );
});

test('payload values are validated against their declared kinds', () => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ name: 42, count: 1 }, /name must be string/],
    [{ name: 'x', count: '1' }, /count must be number/],
    [{ name: 'x', count: 1, force: 'yes' }, /force must be boolean/],
    [{ name: 'x', tags: [1] }, /tags must be string\[\]/],
    [{ name: 'x', tags: 'a' }, /tags must be string\[\]/],
  ];
  for (const [cli, pattern] of cases) {
    assert.throws(() => resolveCommandPayload('demo', cli, schema), pattern);
  }
  assert.throws(
    () => resolveCommandPayload('demo', { name: 'x', count: 1, json: 'yes' }, schema),
    /--json must be boolean/,
  );
  assert.throws(
    () => resolveCommandPayload('demo', { name: 'x', count: 1, consumePayloadFile: 'yes' }, schema),
    /--consume-payload-file must be boolean/,
  );
  assert.throws(
    () => resolveCommandPayload('demo', { name: 'x', count: 1, consumePayloadFile: true }, schema),
    /--consume-payload-file requires --payload-file/,
  );
});

test('payload files must be bounded plain objects with known keys', () => {
  const root = tempRoot();
  const valid = payloadFile(root, { name: 'from-file', count: 3 });
  const resolved = resolveCommandPayload<{ name: string; count: number }>(
    'demo',
    { payloadFile: valid },
    schema,
  );
  assert.equal(resolved.name, 'from-file');
  assert.equal(resolved.count, 3);

  assert.throws(() => resolveCommandPayload('demo', { payloadFile: '' }, schema), /non-empty path/);
  assert.throws(() => resolveCommandPayload('demo', { payloadFile: 42 }, schema), /non-empty path/);
  assert.throws(
    () => resolveCommandPayload('demo', { payloadFile: valid, name: 'inline' }, schema),
    /cannot be combined with inline domain options/,
  );
  assert.throws(
    () => resolveCommandPayload('demo', { payloadFile: valid, n: 'alias' }, schema),
    /cannot be combined with inline domain options/,
  );

  const invalidJson = join(root, 'invalid.json');
  writeFileSync(invalidJson, '{broken');
  assert.throws(
    () => resolveCommandPayload('demo', { payloadFile: invalidJson }, schema),
    /invalid JSON/,
  );

  for (const value of [[1, 2], null, 'text', 42]) {
    const path = payloadFile(root, value);
    assert.throws(
      () => resolveCommandPayload('demo', { payloadFile: path }, schema),
      /top-level plain object/,
    );
  }

  const unknown = payloadFile(root, { name: 'x', count: 1, surprise: true });
  assert.throws(
    () => resolveCommandPayload('demo', { payloadFile: unknown }, schema),
    /unknown key: surprise; allowed keys: name, count, force, tags, mode/,
  );

  const oversized = join(root, 'oversized.json');
  writeFileSync(oversized, `{"name":"${'x'.repeat(256 * 1024)}"}`);
  assert.throws(() => resolveCommandPayload('demo', { payloadFile: oversized }, schema), /exceeds/);

  const symlink = join(root, 'link.json');
  symlinkSync(valid, symlink);
  assert.throws(
    () => resolveCommandPayload('demo', { payloadFile: symlink }, schema),
    /regular non-symlink file/,
  );
});

test('consume-payload-file deletes the exact file only after a successful operation', () => {
  const root = tempRoot();
  const path = payloadFile(root, { name: 'consume', count: 1 });
  const options = resolveCommandPayload<{ name: string }>(
    'demo',
    { payloadFile: path, consumePayloadFile: true },
    schema,
  );
  const result = executeCommandPayload(options, (resolved) => resolved.name);
  assert.equal(result, 'consume');
  assert.equal(existsSync(path), false);

  // A failed operation keeps the payload for retry.
  const retryPath = payloadFile(root, { name: 'retry', count: 1 });
  const retryOptions = resolveCommandPayload<{ name: string }>(
    'demo',
    { payloadFile: retryPath, consumePayloadFile: true },
    schema,
  );
  assert.throws(
    () =>
      executeCommandPayload(retryOptions, () => {
        throw new Error('operation failed');
      }),
    /operation failed/,
  );
  assert.equal(existsSync(retryPath), true);

  // Tampering with the payload after resolution fails closed before deletion.
  const tamperedPath = payloadFile(root, { name: 'tamper', count: 1 });
  const tamperedOptions = resolveCommandPayload<{ name: string }>(
    'demo',
    { payloadFile: tamperedPath, consumePayloadFile: true },
    schema,
  );
  writeFileSync(tamperedPath, JSON.stringify({ name: 'tamper', count: 2 }));
  assert.throws(
    () => executeCommandPayload(tamperedOptions, () => 'ok'),
    /changed before consumption/,
  );
  assert.equal(existsSync(tamperedPath), true);

  // Replacing the payload with a symlink is rejected as identity drift.
  const replacedPath = payloadFile(root, { name: 'replace', count: 1 });
  const replacedOptions = resolveCommandPayload<{ name: string }>(
    'demo',
    { payloadFile: replacedPath, consumePayloadFile: true },
    schema,
  );
  rmSync(replacedPath);
  symlinkSync(join(root, 'elsewhere.json'), replacedPath);
  assert.throws(
    () => executeCommandPayload(replacedOptions, () => 'ok'),
    /changed before consumption/,
  );
});

test('without consumption the payload file stays in place', () => {
  const root = tempRoot();
  const path = payloadFile(root, { name: 'keep', count: 1 });
  const options = resolveCommandPayload<{ name: string }>('demo', { payloadFile: path }, schema);
  assert.equal(
    executeCommandPayload(options, (resolved) => resolved.name),
    'keep',
  );
  assert.equal(existsSync(path), true);
});
