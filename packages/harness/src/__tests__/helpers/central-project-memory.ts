import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { projectMemoryStoreRoot } from '../../lib/memory/project/central-store.js';
import {
  type ProjectBinding,
  readProjectBinding,
} from '../../lib/memory/project/project-registry-files.js';
import { initializeProjectMemory } from '../../lib/project/project-memory.js';
import type { Runtime } from '../../types.js';
import { harnessRuntime } from './harness.js';

export interface CentralProjectFixture {
  root: string;
  runtime: Runtime;
  centralRuntime: Runtime;
  projectRoot: string;
  binding: ProjectBinding;
  storeRoot: string;
  memoryRoot: string;
}

/**
 * Current-layout fixture: `init project` alone creates the binding, central
 * store manifest, project record, and Memory skeleton. There is no legacy
 * layout and no migration machinery.
 */
export function centralProjectFixture(): CentralProjectFixture {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-central-project-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const storeRoot = join(root, 'central-store');
  const runtime = harnessRuntime(root, { projectMemoryStore: storeRoot });
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  const { memoryRoot } = initializeProjectMemory(runtime, projectRoot);
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Expected a project binding');
  return {
    root,
    runtime,
    centralRuntime: runtime,
    projectRoot,
    binding,
    storeRoot: projectMemoryStoreRoot(runtime),
    memoryRoot,
  };
}

/** Same fixture, but the central store manifest is missing so resolution conflicts. */
export function conflictingCentralProjectFixture(): CentralProjectFixture {
  const fixture = centralProjectFixture();
  rmSync(join(fixture.storeRoot, '.harnessmith-store.json'), { force: true });
  return fixture;
}
