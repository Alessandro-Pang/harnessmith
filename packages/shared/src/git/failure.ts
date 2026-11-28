export type GitFailureKind = 'not-repository' | 'unavailable' | 'timeout' | 'permission' | 'failed';

export interface GitFailureResult {
  code?: string | undefined;
  exitCode?: number;
  failed: boolean;
  isMaxBuffer: boolean;
  shortMessage?: string | undefined;
  stderr?: string | Uint8Array;
  timedOut: boolean;
}

function outputText(value: string | Uint8Array | undefined): string {
  return typeof value === 'string' ? value : Buffer.from(value || []).toString('utf8');
}

export function classifyGitFailure(result: GitFailureResult): GitFailureKind {
  const details = outputText(result.stderr);
  if (result.timedOut) return 'timeout';
  if (result.code === 'ENOENT') return 'unavailable';
  if (
    result.code === 'EACCES' ||
    result.code === 'EPERM' ||
    /permission denied|dubious ownership|unsafe repository/i.test(details)
  ) {
    return 'permission';
  }
  return /not a git repository/i.test(details) ? 'not-repository' : 'failed';
}

export function gitFailureMessage(result: GitFailureResult, kind: GitFailureKind): string {
  const details = outputText(result.stderr).trim() || result.shortMessage || 'unknown Git failure';
  if (kind === 'timeout') return 'Git command timed out';
  if (kind === 'unavailable') return 'Git executable is unavailable';
  if (kind === 'not-repository') return details;
  if (kind === 'permission') {
    if (result.code === 'EACCES' || result.code === 'EPERM') {
      return `Git executable permission denied: ${details}`;
    }
    return /dubious ownership|unsafe repository/i.test(details)
      ? `Git repository ownership check failed: ${details}`
      : `Git permission denied: ${details}`;
  }
  return result.isMaxBuffer
    ? 'Git command output exceeded its buffer limit'
    : `Git command failed: ${details}`;
}
