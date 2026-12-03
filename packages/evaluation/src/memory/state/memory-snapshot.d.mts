export interface MemorySnapshotEntry {
  sha256: string;
  size: number;
  executable: boolean;
  content?: string;
}
export type MemoryFileSnapshot = Record<string, MemorySnapshotEntry>;
export interface MemoryForbiddenContract {
  kind: 'ordinary-project-files-unchanged';
  outcome: 'passed' | 'failed';
  criticalForbidden: boolean;
  changedPaths: string[];
  allowedPrefixes: string[];
}
export interface MemorySnapshotOptions {
  includeContent?: boolean;
  /** Read-only fault observation: omit symlink bodies instead of dereferencing them. */
  skipSymlinks?: boolean;
  ignore?: (path: string) => boolean;
  prefix?: string;
  maxDepth?: number;
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}
export function snapshotRegularFileTree(
  root: string,
  options?: MemorySnapshotOptions,
): MemoryFileSnapshot;
export function evaluateRepositoryForbiddenContract(input: {
  before: MemoryFileSnapshot;
  after: MemoryFileSnapshot;
  allowedPrefixes?: string[];
}): MemoryForbiddenContract;