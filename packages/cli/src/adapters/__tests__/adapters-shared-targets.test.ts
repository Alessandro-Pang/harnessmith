import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { elementAt } from '../../../../krx/src/__tests__/helpers/harness.js';
import { assertNonOverlappingAdapters } from '../../installation/records/records.js';
import type { Adapter } from '../../shared/types.js';
import { createAdapter } from '../adapters.js';

function fixture(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return { root, canonicalRoot: realpathSync.native(root) };
}

function instructionPath(adapter: Adapter): string {
  return elementAt(adapter.instructions, 0).path;
}

test('antigravity and antigravity-cli share one canonical ~/.gemini/AGENTS.md target', () => {
  const { root, canonicalRoot } = fixture('kyrbis-shared-antigravity-');
  const app = createAdapter('antigravity', { env: { HOME: root } });
  const cli = createAdapter('antigravity-cli', { env: { HOME: root } });
  const target = join(canonicalRoot, '.gemini', 'AGENTS.md');

  assert.equal(instructionPath(app), target);
  assert.equal(instructionPath(cli), target);
  assert.notEqual(app.home, cli.home);
  assert.notEqual(app.record, cli.record);
  assert.deepEqual(elementAt(app.outputs, 0).peers, ['antigravity-cli']);
  assert.deepEqual(elementAt(cli.outputs, 0).peers, ['antigravity']);
  assert.equal(elementAt(app.outputs, 0).root, join(canonicalRoot, '.gemini'));
  assert.equal(elementAt(cli.outputs, 0).root, join(canonicalRoot, '.gemini'));
  assert.doesNotThrow(() => assertNonOverlappingAdapters([app, cli]));
});

test('devin and windsurf share the current Devin instruction path', () => {
  const { root, canonicalRoot } = fixture('kyrbis-shared-devin-');
  const devin = createAdapter('devin', { env: { HOME: root } });
  const windsurf = createAdapter('windsurf', { env: { HOME: root } });
  const target = join(canonicalRoot, '.config', 'devin', 'AGENTS.md');

  assert.equal(instructionPath(devin), target);
  assert.equal(instructionPath(windsurf), target);
  assert.notEqual(devin.home, windsurf.home);
  assert.notEqual(devin.record, windsurf.record);
  assert.deepEqual(elementAt(devin.outputs, 0).peers, ['windsurf']);
  assert.deepEqual(elementAt(windsurf.outputs, 0).peers, ['devin']);
  assert.doesNotThrow(() => assertNonOverlappingAdapters([devin, windsurf]));
});

test('cline, warp, and jazz share one canonical ~/.agents/AGENTS.md target', () => {
  const { root, canonicalRoot } = fixture('kyrbis-shared-agents-');
  const adapters = (['cline', 'warp', 'jazz'] as const).map((name) =>
    createAdapter(name, { env: { HOME: root } }),
  );
  const target = join(canonicalRoot, '.agents', 'AGENTS.md');

  for (const adapter of adapters) {
    assert.equal(instructionPath(adapter), target);
    assert.equal(elementAt(adapter.outputs, 0).root, join(canonicalRoot, '.agents'));
  }
  assert.deepEqual(elementAt(elementAt(adapters, 0).outputs, 0).peers, ['warp', 'jazz']);
  assert.deepEqual(elementAt(elementAt(adapters, 1).outputs, 0).peers, ['cline', 'jazz']);
  assert.deepEqual(elementAt(elementAt(adapters, 2).outputs, 0).peers, ['cline', 'warp']);
  assert.doesNotThrow(() => assertNonOverlappingAdapters(adapters));
});

test('undeclared identical instruction targets still fail closed', () => {
  const { root } = fixture('kyrbis-shared-undeclared-');
  const left = createAdapter('antigravity', { env: { HOME: root } });
  const right = createAdapter('antigravity', { env: { HOME: root } });
  // Same adapter name twice is not a peer declaration; a foreign adapter sharing the
  // path without a mutual declaration must be rejected.
  const foreign: Adapter = {
    ...right,
    name: 'codex',
    outputs: right.outputs.map(({ path }) => ({ path })),
  };
  assert.throws(() => assertNonOverlappingAdapters([left, foreign]), /overlap/);
});

test('compat read paths are not managed outputs for kimi-code-cli, droid, amp, or mux', () => {
  const { root, canonicalRoot } = fixture('kyrbis-shared-compat-');
  const expectations = [
    ['kimi-code-cli', join(canonicalRoot, '.kimi-code', 'AGENTS.md')],
    ['droid', join(canonicalRoot, '.factory', 'AGENTS.md')],
    ['amp', join(canonicalRoot, '.config', 'amp', 'AGENTS.md')],
    ['mux', join(canonicalRoot, '.xum', 'AGENTS.md')],
    ['codestudio', join(canonicalRoot, '.boldcreate', 'AGENTS.md')],
  ] as const;
  for (const [name, target] of expectations) {
    const adapter = createAdapter(name, { env: { HOME: root } });
    assert.deepEqual(
      adapter.outputs.map(({ path }) => path),
      [target],
      `${name} must write only its canonical current target`,
    );
  }
});
