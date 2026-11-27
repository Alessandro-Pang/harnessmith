import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { exportProjectBackup } from '../../lib/backup/backup-export.js';
import { initializeCentralStore } from '../../lib/memory/central-store.js';
import {
  bindingPath,
  type ProjectBinding,
  readProjectBinding,
} from '../../lib/memory/project-registry-files.js';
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
 * Minimal central-layout fixture: a legacy checkout whose backup binding is
 * switched to `memoryLayout: 'central'`, plus an initialized central store
 * manifest, project record, and memory root. It deliberately does not run the
 * full phase-3B migration machinery.
 */
export function centralProjectFixture(): CentralProjectFixture {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-central-project-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  initializeProjectMemory(runtime, projectRoot);
  exportProjectBackup({ runtime, projectRoot, output: join(root, 'bundle') });
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Expected a backup binding');
  writeFileSync(
    bindingPath(runtime.stateRoot, projectRoot),
    `${JSON.stringify({ ...binding, memoryLayout: 'central' }, null, 2)}\n`,
  );
  const storeRoot = join(root, 'central-store');
  const centralRuntime = harnessRuntime(root, { projectMemoryStore: storeRoot });
  initializeCentralStore(centralRuntime);
  const projectDirectory = join(storeRoot, 'projects', binding.projectId);
  const memoryRoot = join(projectDirectory, 'agent-docs');
  mkdirSync(memoryRoot, { recursive: true });
  writeFileSync(
    join(projectDirectory, 'project.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        projectId: binding.projectId,
        displayName: 'checkout',
        remoteAliases: [],
      },
      null,
      2,
    )}\n`,
  );
  initializeProjectMemory(centralRuntime, projectRoot);
  return { root, runtime, centralRuntime, projectRoot, binding, storeRoot, memoryRoot };
}

/** Same fixture, but the central store manifest is missing so resolution conflicts. */
export function conflictingCentralProjectFixture(): Omit<CentralProjectFixture, 'memoryRoot'> & {
  memoryRoot: string;
} {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-central-conflict-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  initializeProjectMemory(runtime, projectRoot);
  exportProjectBackup({ runtime, projectRoot, output: join(root, 'bundle') });
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Expected a backup binding');
  writeFileSync(
    bindingPath(runtime.stateRoot, projectRoot),
    `${JSON.stringify({ ...binding, memoryLayout: 'central' }, null, 2)}\n`,
  );
  const storeRoot = join(root, 'central-store');
  const centralRuntime = harnessRuntime(root, { projectMemoryStore: storeRoot });
  const memoryRoot = join(storeRoot, 'projects', binding.projectId, 'agent-docs');
  return { root, runtime, centralRuntime, projectRoot, binding, storeRoot, memoryRoot };
}
