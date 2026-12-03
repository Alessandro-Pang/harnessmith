import { existsSync, statSync } from 'node:fs';
import { basename, dirname, join, parse, resolve } from 'node:path';
import { canonicalPath } from '@kyrbis/shared/filesystem/path';
import type { ProjectSnapshot } from '../../types.js';
import {
  createProjectGitBudget,
  GitOutputBudgetError,
  type ProjectGitBudget,
  type ProjectSnapshotOptions,
  projectGit,
  projectGitRaw,
} from './project-git.js';
import { packageManager, packageScripts } from './project-package.js';
import {
  localWorkspaceDigest,
  type WorkspaceDigestReport,
  workspaceDigest,
  workspaceDigestByteLimit,
  workspaceDigestFileLimit,
} from './project-workspace-digest.js';

export type { ProjectSnapshotOptions } from './project-git.js';
export {
  workspaceDigestByteLimit,
  workspaceDigestFileLimit,
} from './project-workspace-digest.js';

export const statusRawByteLimit = 1024 * 1024;

export interface ProjectSnapshotBudgetResult {
  snapshot: ProjectSnapshot;
  workspace: WorkspaceDigestReport;
  statusRawBytes: number;
  statusRawByteLimit: number;
  /** True when the producer stopped Git status output at the byte limit. */
  statusRawTruncated: boolean;
}

function projectLocation(
  input: string,
  budget: ProjectGitBudget,
): {
  requested: string;
  repository: string | null;
  root: string;
} {
  const inputPath = resolve(input);
  if (!existsSync(inputPath)) throw new Error(`Path does not exist: ${inputPath}`);
  const requested = canonicalPath(inputPath);
  const repository = projectGit(requested, ['rev-parse', '--show-toplevel'], budget);
  const root = canonicalPath(
    repository || (statSync(requested).isDirectory() ? requested : dirname(requested)),
  );
  return {
    requested,
    repository: repository ? root : null,
    root,
  };
}

export function resolveProjectRoot(
  input = process.cwd(),
  options: ProjectSnapshotOptions = {},
): string {
  return projectLocation(input, createProjectGitBudget(options)).root;
}

function nearestAgents(start: string, stop: string): string[] {
  const files: string[] = [];
  let current = resolve(start);
  if (!statSync(current).isDirectory()) current = dirname(current);
  while (true) {
    const candidate = join(current, 'AGENTS.md');
    if (existsSync(candidate)) files.push(candidate);
    if (current === stop || current === parse(current).root) break;
    current = dirname(current);
  }
  return files;
}

function snapshotMemory(root: string, options: ProjectSnapshotOptions): ProjectSnapshot['memory'] {
  if (options.memorySnapshot) return options.memorySnapshot(root, options.runtime);
  // No Memory provider injected: report the conventional projection path as
  // uninitialized. Callers that need the real Memory state inject the
  // memory-owned provider; the workspace area never reads Memory itself.
  const link = join(root, '.agent-docs');
  return { root: link, exists: existsSync(link), initialized: false };
}

function computeProjectSnapshot(
  input: string,
  options: ProjectSnapshotOptions,
): ProjectSnapshotBudgetResult {
  const budget = createProjectGitBudget(options);
  const { requested, repository, root } = projectLocation(input, budget);
  let statusRaw: Buffer | null = null;
  let statusRawTruncated = false;
  if (repository) {
    try {
      // Producer-side cap: oversized status output is stopped at the limit
      // instead of being fully read and limited afterwards.
      statusRaw = projectGitRaw(root, ['status', '--short'], budget, statusRawByteLimit);
    } catch (error) {
      if (!(error instanceof GitOutputBudgetError)) throw error;
      statusRawTruncated = true;
      budget.exhausted = true;
    }
  }
  const status = statusRaw?.toString('utf8').trim() ?? null;
  const statusRawBytes = statusRaw?.length ?? 0;
  const branch = repository ? projectGit(root, ['branch', '--show-current'], budget) : null;
  const head = repository ? projectGit(root, ['rev-parse', '--short=12', 'HEAD'], budget) : null;
  let workspace: WorkspaceDigestReport;
  if (statusRawTruncated) {
    workspace = {
      status: 'budget-exhausted',
      digest: null,
      changedFiles: 0,
      bytesHashed: 0,
      fileLimit: workspaceDigestFileLimit,
      byteLimit: workspaceDigestByteLimit,
      reason: `Status raw input budget-exhausted at the ${statusRawByteLimit} byte producer limit`,
    };
  } else if (budget.exhausted) {
    workspace = {
      status: 'unavailable',
      digest: null,
      changedFiles: 0,
      bytesHashed: 0,
      fileLimit: workspaceDigestFileLimit,
      byteLimit: workspaceDigestByteLimit,
      reason: 'Git budget exhausted before the workspace digest could be computed',
    };
  } else if (repository) {
    workspace = workspaceDigest(root, budget);
  } else {
    workspace = localWorkspaceDigest(root);
  }
  const snapshot: ProjectSnapshot = {
    requested,
    root,
    name: basename(root),
    isGitRepository: Boolean(repository),
    branch,
    head,
    dirty: status === null ? null : status.length > 0,
    workspaceDigest: workspace.digest,
    status: status ? status.split(/\r?\n/) : [],
    agents: nearestAgents(requested, root),
    docs: existsSync(join(root, 'docs')),
    memory: snapshotMemory(root, options),
    packageManager: packageManager(root),
    packageScripts: packageScripts(root),
    manifests: [
      'package.json',
      'go.mod',
      'pyproject.toml',
      'Cargo.toml',
      'Makefile',
      'Taskfile.yml',
    ].filter((name) => existsSync(join(root, name))),
  };
  return { snapshot, workspace, statusRawBytes, statusRawByteLimit, statusRawTruncated };
}

/**
 * Snapshot plus the structured workspace/status budget report. Bootstrap uses
 * this so the workspace digest is computed once and shared with task acceptance
 * freshness, and budget exhaustion is reported instead of hidden behind a null.
 */
export function projectSnapshotWithBudget(
  input = process.cwd(),
  options: ProjectSnapshotOptions = {},
): ProjectSnapshotBudgetResult {
  return computeProjectSnapshot(input, options);
}

export function projectSnapshot(
  input = process.cwd(),
  options: ProjectSnapshotOptions = {},
): ProjectSnapshot {
  return computeProjectSnapshot(input, options).snapshot;
}
