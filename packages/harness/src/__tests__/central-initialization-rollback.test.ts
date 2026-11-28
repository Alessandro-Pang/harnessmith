import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';
import { listProjectBindings } from '../lib/memory/project/project-binding.js';
import { ensureCentralProjectContext } from '../lib/project/project-central-context.js';
import { harnessRuntime } from './helpers/harness.js';

vi.mock('../lib/project/project-memory-skeleton.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/project/project-memory-skeleton.js')>();
  return {
    ...actual,
    initializeMemorySkeleton: () => {
      throw new Error('Injected skeleton failure');
    },
  };
});

test('central initialization rolls back its binding and project record while retaining the shared store', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-central-init-rollback-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });

  expect(() => ensureCentralProjectContext(runtime, projectRoot)).toThrow(
    /Injected skeleton failure/,
  );
  expect(listProjectBindings(runtime.stateRoot)).toEqual([]);

  const storeRoot = join(runtime.harnessHome, 'project-memory');
  expect(existsSync(join(storeRoot, '.harnessmith-store.json'))).toBe(true);
  const projectsRoot = join(storeRoot, 'projects');
  const projectIds = existsSync(projectsRoot) ? readdirSync(projectsRoot) : [];
  expect(projectIds).toHaveLength(1);
  expect(existsSync(join(projectsRoot, projectIds[0] as string, 'project.json'))).toBe(false);
});
