import { basename } from 'node:path';
import {
  commandSourceLayers,
  safeCommandSegments,
  securityScanSegments,
} from './command-segments.mjs';
import { tokenizeSingleCommand } from './command-tokens.mjs';

/** @param {string[]} args */
export function gitSubcommand(args) {
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(value)) {
      index += 1;
      continue;
    }
    if (/^--(?:git-dir|work-tree|namespace)=/.test(value) || value.startsWith('-')) continue;
    return value;
  }
  return null;
}

/** @param {string[]} tokens */
function tokensAreGitCommit(tokens) {
  return basename(tokens[0] ?? '') === 'git' && gitSubcommand(tokens.slice(1)) === 'commit';
}

// Last-resort detection for a segment whose complete argv cannot be tokenized. It is deliberately
// limited to a Git command at a segment boundary and Git options before the explicit `commit`
// subcommand; prose such as `echo "git commit"` is not an attempt.
const suspiciousGitCommit =
  /^(?:[^\s;&|]+\/)?git\s+(?:(?:-C|-c|--git-dir|--work-tree|--namespace)\s+\S+\s+|--(?:git-dir|work-tree|namespace)=\S+\s+|-\S+\s+)*commit(?:\s|$)/iu;

/** @param {string} source */
function containsUnauditableGitCommit(source) {
  return securityScanSegments(source).some((segment) => suspiciousGitCommit.test(segment));
}

/**
 * Whether a command attempts `git commit`, including failed and safely segmented compound attempts.
 * An unauditable segment that still begins with an explicit Git commit invocation fails closed.
 * @param {unknown} command
 */
export function gitCommitAttempt(command) {
  const sources = commandSourceLayers(command);
  const unauditableSources = [];
  for (const source of sources) {
    const segments = safeCommandSegments(source);
    if (!segments) {
      unauditableSources.push(source);
      continue;
    }
    for (const segment of segments) {
      const tokens = tokenizeSingleCommand(segment);
      if (tokens ? tokensAreGitCommit(tokens) : suspiciousGitCommit.test(segment)) return true;
    }
  }
  return unauditableSources.some(containsUnauditableGitCommit);
}
