import {
  ensureProjectBinding,
  listProjectBindings,
  readProjectBinding,
} from '../../lib/backup/identity.js';
import { applyProjectReconcile, planProjectReconcile } from '../../lib/backup/project-reconcile.js';
import { readProjectRemoteUrls } from '../../lib/backup/remotes.js';
import { projectSnapshot, resolveProjectRoot } from '../../lib/project/project.js';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Io, Runtime } from '../../types.js';

function print(io: Io, json: boolean, value: unknown): void {
  io.log(json ? JSON.stringify(value) : JSON.stringify(value, null, 2));
}

export function projectListCommand(runtime: Runtime, json: boolean, io: Io): void {
  print(io, json, listProjectBindings(runtime.stateRoot));
}

export function projectStatusCommand(
  runtime: Runtime,
  { project, json = false }: { project: string; json?: boolean },
  io: Io,
): void {
  const projectRoot = resolveProjectRoot(project);
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  const initialized = projectSnapshot(projectRoot).memory.initialized;
  print(io, json, {
    projectRoot,
    resolution: binding ? 'bound' : initialized ? 'legacy' : 'unbound',
    ...(binding ? { binding } : {}),
  });
}

export function projectBindCommand(
  runtime: Runtime,
  { projectId, project, json = false }: { projectId: string; project: string; json?: boolean },
  io: Io,
): void {
  assertRuntimeCanMutate(runtime);
  const projectRoot = resolveProjectRoot(project);
  const binding = ensureProjectBinding({
    stateRoot: runtime.stateRoot,
    projectRoot,
    projectId,
    remoteUrls: readProjectRemoteUrls(projectRoot),
  });
  print(io, json, binding);
}

export function projectReconcileCommand(
  runtime: Runtime,
  {
    roots,
    proposal,
    yes = false,
    json = false,
  }: {
    roots: string[];
    proposal?: string;
    yes?: boolean;
    json?: boolean;
  },
  io: Io,
): void {
  if (proposal || yes) {
    if (!proposal || !yes)
      throw new Error('Reconcile apply requires both --proposal <id> and --yes');
    assertRuntimeCanMutate(runtime);
    print(io, json, applyProjectReconcile(runtime, roots, proposal));
    return;
  }
  print(io, json, planProjectReconcile(runtime, roots));
}
