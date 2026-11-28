import { join } from 'node:path';
import { withExclusiveDirectoryLock } from '../lib/filesystem/exclusive-lock.js';
import { writeIfMissing } from '../lib/filesystem/files.js';
import { readTemplate, render } from '../lib/filesystem/templates.js';
import { withUserDataCoordinationLocks } from '../lib/filesystem/user-data-lock.js';
import { initializeGlobalMemory } from '../lib/memory/lifecycle/global-memory.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import {
  parseRepositoryMap,
  renderRepositoryMap,
} from '../lib/repository-map/repository-map-format.js';
import { assertRuntimeCanMutate } from '../runtime.js';
import type { Io, Runtime } from '../types.js';

export function initGlobal(
  runtime: Runtime,
  io: Io = console,
  inheritedLockKeys: string[] = [],
): void {
  assertRuntimeCanMutate(runtime);
  const { created, repairedProfileRoute } = initializeGlobalMemory(runtime, inheritedLockKeys);
  if (created.length > 0) {
    io.log(`Initialized global memory: ${runtime.memoryHome}`);
    for (const path of created) io.log(`  created ${path}`);
  } else if (repairedProfileRoute) {
    io.log(`Updated global memory profile route: ${runtime.memoryHome}`);
  } else {
    io.log(`Global memory already initialized: ${runtime.memoryHome}`);
  }
}

export function initPersonal(
  runtime: Runtime,
  io: Io = console,
  inheritedLockKeys: string[] = [],
): void {
  assertRuntimeCanMutate(runtime);
  const templates = [
    ['README.md', 'personal/README.md'],
    ['AGENTS.md', 'personal/AGENTS.md'],
    [join('projects', 'repository-map.yaml'), 'personal/projects/repository-map.yaml'],
  ] as const;
  withUserDataCoordinationLocks([runtime.personalHome], inheritedLockKeys, () => {
    withExclusiveDirectoryLock(runtime.personalHome, 'Personal overlay', () => {
      const created: string[] = [];
      for (const [destinationName, templateName] of templates) {
        const destination = join(runtime.personalHome, destinationName);
        const content = render(runtime, readTemplate(runtime, templateName));
        if (writeIfMissing(destination, content)) created.push(destination);
      }
      // The markdown view is generated from the YAML template through the real
      // renderer; no static markdown template ships anymore.
      const mapView = join(runtime.personalHome, 'projects', 'repository-map.md');
      const mapTemplate = render(
        runtime,
        readTemplate(runtime, 'personal/projects/repository-map.yaml'),
      );
      if (writeIfMissing(mapView, renderRepositoryMap(parseRepositoryMap(mapTemplate)))) {
        created.push(mapView);
      }
      if (created.length > 0) {
        io.log(`Initialized personal Harness overlay: ${runtime.personalHome}`);
        for (const path of created) io.log(`  created ${path}`);
      } else {
        io.log(`Personal Harness overlay already initialized: ${runtime.personalHome}`);
      }
    });
  });
}

export function initProject(
  runtime: Runtime,
  input = '.',
  io: Io = console,
  options: { projection?: boolean } = {},
): void {
  assertRuntimeCanMutate(runtime);
  const { memoryRoot, created } = initializeProjectMemory(
    runtime,
    input,
    options.projection ? { projection: true } : {},
  );
  io.log(`Initialized project memory: ${memoryRoot}`);
  for (const path of created) io.log(`  created ${path}`);
  if (created.length === 0) io.log('  no changes');
}
