import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { initializeCentralStore } from '../lib/memory/project/central-store.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-store-containment-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  mkdirSync(runtime.memoryHome, { recursive: true });
  return { root, runtime };
}

test('central store init rejects a symlink alias that resolves inside global Memory', () => {
  const { root, runtime } = fixture();
  const inside = join(runtime.memoryHome, 'nested-store');
  mkdirSync(inside, { recursive: true });
  const alias = join(root, 'store-alias');
  symlinkSync(inside, alias, 'dir');
  const aliased = harnessRuntime(root, { projectMemoryStore: alias });

  expect(() => initializeCentralStore(aliased)).toThrow(/separate|global/i);
  expect(existsSync(join(inside, '.harnessmith-store.json'))).toBe(false);
});

test('central store init rejects a symlink alias whose canonical root contains global Memory', () => {
  const { root } = fixture();
  const parentAlias = join(root, 'parent-alias');
  symlinkSync(root, parentAlias, 'dir');
  const aliased = harnessRuntime(root, { projectMemoryStore: parentAlias });

  expect(() => initializeCentralStore(aliased)).toThrow(/separate|global/i);
  expect(existsSync(join(root, '.harnessmith-store.json'))).toBe(false);
});

test('central store init still accepts a canonical separate store root', () => {
  const { root } = fixture();
  const storeRoot = join(root, 'central-store');
  const runtime = harnessRuntime(root, { projectMemoryStore: storeRoot });
  expect(initializeCentralStore(runtime)).toMatchObject({ action: 'initialized', storeRoot });
});
