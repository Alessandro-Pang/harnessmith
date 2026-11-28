import { existsSync, lstatSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { assertSafePath, canonicalPath, isPathInside } from '@harnessmith/shared/filesystem/path';
import { sha256Prefixed as sha256Text } from '@harnessmith/shared/text/sha256';
import type { Runtime } from '../../../types.js';
import { calendarDate } from '../../filesystem/calendar-date.js';
import { listFiles } from '../../filesystem/file-discovery.js';
import { readProjectBinding, readProjectIdentity } from '../../memory/project/project-binding.js';
import {
  findIdentityByAliases,
  type ProjectBinding,
} from '../../memory/project/project-registry-files.js';
import { normalizeRemoteAlias } from '../../memory/project/remote-alias.js';
import { ensureCentralProjectContext } from '../../project/project-memory.js';
import { readProjectRemoteUrls } from '../../workspace/project-remotes.js';
import { resolveProjectRoot } from '../../workspace/project-snapshot.js';

export interface ProjectReconcileAction {
  projectRoot: string;
  action: 'already-bound' | 'bind' | 'unbound' | 'ambiguous' | 'conflict';
  projectId?: string;
  reasonCode?: string;
}

export interface ProjectReconcileProposal {
  schemaVersion: 1;
  proposalId: string;
  roots: string[];
  expiresOn: string;
  actions: ProjectReconcileAction[];
}

function candidateProjectRoot(path: string): string | undefined {
  const name = basename(path);
  if (name === '.git') return dirname(path);
  if (name === 'config' && basename(dirname(path)) === '.git') return dirname(dirname(path));
  if (name === 'README.md' && basename(dirname(path)) === '.agent-docs') {
    return dirname(dirname(path));
  }
  return undefined;
}

function discoverProjectRoots(roots: string[]): string[] {
  const discovered = new Set<string>();
  for (const input of roots) {
    const root = canonicalPath(input);
    if (!existsSync(root) || !lstatSync(root).isDirectory()) {
      throw new Error(`Reconcile root is not a directory: ${root}`);
    }
    assertSafePath(root, root);
    for (const path of listFiles(root, {
      maxDepth: 8,
      maxEntries: 10_000,
      maxDurationMs: 10_000,
      excludeDirectory: (directory) => basename(directory) === 'node_modules',
    })) {
      const candidate = candidateProjectRoot(path);
      if (!candidate || !isPathInside(root, candidate)) continue;
      discovered.add(resolveProjectRoot(candidate));
    }
  }
  return [...discovered].sort();
}

export function planProjectReconcile(runtime: Runtime, roots: string[]): ProjectReconcileProposal {
  const canonicalRoots = roots.map(canonicalPath).sort();
  const actions = discoverProjectRoots(canonicalRoots).map(
    (projectRoot): ProjectReconcileAction => {
      try {
        if (readProjectBinding(runtime.stateRoot, projectRoot)) {
          return { projectRoot, action: 'already-bound' };
        }
        const candidates = new Set<string>();
        let ambiguous = false;
        for (const url of readProjectRemoteUrls(projectRoot).map(normalizeRemoteAlias)) {
          if (!url) continue;
          try {
            const identity = findIdentityByAliases(runtime.stateRoot, [url]);
            if (identity) candidates.add(identity.projectId);
          } catch {
            ambiguous = true;
          }
        }
        if (ambiguous || candidates.size > 1) {
          return { projectRoot, action: 'ambiguous', reasonCode: 'multiple-project-candidates' };
        }
        const projectId = [...candidates][0];
        if (!projectId) return { projectRoot, action: 'unbound' };
        return { projectRoot, action: 'bind', projectId };
      } catch (error) {
        return { projectRoot, action: 'conflict', reasonCode: String(error) };
      }
    },
  );
  const expiresOn = calendarDate(runtime);
  return {
    schemaVersion: 1,
    proposalId: sha256Text(JSON.stringify({ roots: canonicalRoots, expiresOn, actions })),
    roots: canonicalRoots,
    expiresOn,
    actions,
  };
}

export function applyProjectReconcile(
  runtime: Runtime,
  roots: string[],
  proposalId: string,
): { applied: ProjectBinding[]; skipped: ProjectReconcileAction[] } {
  const proposal = planProjectReconcile(runtime, roots);
  if (proposal.proposalId !== proposalId) {
    throw new Error('Project reconcile proposal is stale or changed');
  }
  const applied: ProjectBinding[] = [];
  const failures: string[] = [];
  for (const action of proposal.actions) {
    if (action.action !== 'bind' || !action.projectId) continue;
    try {
      const identity = readProjectIdentity(runtime.stateRoot, action.projectId);
      // Reconcile binds with the full central context, never a bare binding.
      const { binding } = ensureCentralProjectContext(runtime, action.projectRoot, {
        projectId: identity.projectId,
        identityHint: identity,
      });
      applied.push(binding);
    } catch (error) {
      failures.push(`${action.projectRoot}: ${String(error)}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(
      `Project reconcile partially applied (${applied.length} bound): ${failures.join('; ')}`,
    );
  }
  return {
    applied,
    skipped: proposal.actions.filter((action) => action.action !== 'bind'),
  };
}
