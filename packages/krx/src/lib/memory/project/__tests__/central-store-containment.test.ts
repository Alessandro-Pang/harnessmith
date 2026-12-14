import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import {
  centralProjectMemoryRoot,
  centralProjectRecordPath,
  centralProjectTaskRoot,
  initializeCentralStore,
  projectMemoryStoreRoot,
} from '../central-store.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-store-containment-'));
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
  expect(existsSync(join(inside, '.kyrbis-store.json'))).toBe(false);
});

test('central store init rejects a symlink alias whose canonical root contains global Memory', () => {
  const { root } = fixture();
  const parentAlias = join(root, 'parent-alias');
  symlinkSync(root, parentAlias, 'dir');
  const aliased = harnessRuntime(root, { projectMemoryStore: parentAlias });

  expect(() => initializeCentralStore(aliased)).toThrow(/separate|global/i);
  expect(existsSync(join(root, '.kyrbis-store.json'))).toBe(false);
});

test('central store init still accepts a canonical separate store root', () => {
  const { root } = fixture();
  const storeRoot = join(root, 'central-store');
  const runtime = harnessRuntime(root, { projectMemoryStore: storeRoot });
  expect(initializeCentralStore(runtime)).toMatchObject({ action: 'initialized', storeRoot });
});

test('a symlinked projects ancestor can never redirect a central path outside the store', () => {
  const { root } = fixture();
  const storeRoot = join(root, 'central-store');
  const scoped = harnessRuntime(root, { projectMemoryStore: storeRoot });
  initializeCentralStore(scoped);
  const outside = join(root, 'outside');
  mkdirSync(outside, { recursive: true });
  symlinkSync(outside, join(storeRoot, 'projects'), 'dir');

  for (const build of [
    () => centralProjectMemoryRoot(scoped, 'prj_1'),
    () => centralProjectTaskRoot(scoped, 'prj_1'),
    () => centralProjectRecordPath(scoped, 'prj_1'),
  ]) {
    expect(build).toThrow(/symbolic link|Unsafe path/i);
  }
  expect(projectMemoryStoreRoot(scoped)).toBe(storeRoot);
  expect(existsSync(join(outside, 'prj_1'))).toBe(false);
});
