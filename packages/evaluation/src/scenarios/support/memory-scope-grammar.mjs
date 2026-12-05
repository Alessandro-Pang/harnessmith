import { isAbsolute, resolve } from 'node:path';
import { sameCanonicalPath } from './paths.mjs';

/**
 * Whether one project-scope operand targets the fixture project root from the
 * given effective working directory. `.` means the cwd itself; any other
 * operand resolves against it. Canonical comparison keeps symlinked temp
 * roots equivalent; anything else fails closed.
 *
 * @param {unknown} value
 * @param {string} repo
 * @param {string} [cwd]
 */
export function projectScopeTargetsRepo(value, repo, cwd = repo) {
  if (typeof value !== 'string' || !value) return false;
  const target = value === '.' ? cwd : isAbsolute(value) ? resolve(value) : resolve(cwd, value);
  return sameCanonicalPath(target, repo);
}

/**
 * Value-taking options of the audited memory subcommands (besides `--project`).
 * @type {Record<string, ReadonlySet<string>>}
 */
const memoryScopeValueFlags = {
  list: new Set(),
  maintain: new Set(),
  search: new Set([
    '--mode',
    '--limit',
    '--max-line-length',
    '--max-depth',
    '--max-entries',
    '--max-directories',
    '--max-files',
    '--max-file-bytes',
    '--max-total-bytes',
    '--max-duration-ms',
  ]),
  capture: new Set(['--payload-file']),
};

/**
 * Boolean options of the audited memory subcommands; unknown flags fail closed.
 * @type {Record<string, ReadonlySet<string>>}
 */
const memoryScopeBooleanFlags = {
  list: new Set(['--json']),
  maintain: new Set(['--json']),
  search: new Set(['--json', '--refresh-index']),
  capture: new Set(['--json']),
};

/**
 * @typedef {{ positional: string | null, positionalCount: number, positionalBeforeFlag: boolean,
 *   projectFlag: string | null, projectCount: number }} ScopeTokenScan
 */

/**
 * Scan the operand tokens of one audited memory subcommand. Any malformed or
 * unknown token, `--global`, or missing/empty/dash-led flag value fails closed
 * (`null`); value-taking options never surface their value as a positional.
 *
 * @param {unknown[]} args
 * @param {ReadonlySet<string>} valueFlags
 * @param {ReadonlySet<string>} booleanFlags
 * @returns {ScopeTokenScan | null}
 */
function scanScopeTokens(args, valueFlags, booleanFlags) {
  /** @type {ScopeTokenScan} */
  const scan = {
    positional: null,
    positionalCount: 0,
    positionalBeforeFlag: false,
    projectFlag: null,
    projectCount: 0,
  };
  for (let index = 2; index < args.length; index += 1) {
    const token = args[index];
    if (typeof token !== 'string' || !token) return null;
    if (token === '--global') return null;
    if (token === '--project' || valueFlags.has(token)) {
      const value = args[index + 1];
      if (typeof value !== 'string' || !value || value.startsWith('-')) return null;
      if (token === '--project') {
        scan.projectFlag = value;
        scan.projectCount += 1;
      }
      index += 1;
      continue;
    }
    if (token.startsWith('--project=')) {
      const value = token.slice('--project='.length);
      if (!value) return null;
      scan.projectFlag = value;
      scan.projectCount += 1;
      continue;
    }
    if (token.startsWith('-')) {
      if (!booleanFlags.has(token)) return null;
      continue;
    }
    if (scan.projectCount === 0) scan.positionalBeforeFlag = true;
    scan.positionalCount += 1;
    if (scan.positional === null) scan.positional = token;
  }
  return scan;
}

/**
 * The single fixture-project scope of an auditable `memory list/maintain/
 * search/capture` argument list, mirroring the Runtime unified scope grammar:
 * one positional scope OR one `--project <path>` / `--project=<path>` flag,
 * never both, never duplicated, never combined with `--global`. For search the
 * trailing positionals are query words, and a positional scope before a
 * `--project` flag is a conflict. Unknown options and extra positionals fail
 * closed. Returns the scope operand only when it targets the fixture repo from
 * the effective cwd; otherwise `null`.
 *
 * @param {unknown} args harness arguments starting with `['memory', subcommand, ...]`
 * @param {string} repo
 * @param {string} [cwd]
 * @returns {string | null}
 */
export function memoryProjectScope(args, repo, cwd = repo) {
  if (!Array.isArray(args) || args[0] !== 'memory') return null;
  const subcommand = args[1];
  const valueFlags = memoryScopeValueFlags[subcommand];
  const booleanFlags = memoryScopeBooleanFlags[subcommand];
  if (!valueFlags || !booleanFlags) return null;
  const scan = scanScopeTokens(args, valueFlags, booleanFlags);
  if (!scan || scan.projectCount > 1) return null;
  const queryWords = subcommand === 'search';
  if (scan.projectCount === 1) {
    // A flagged scope never shares the command with a positional scope; for
    // search, positionals after the flag are query words, not a second scope.
    if (scan.positionalCount > 0 && (!queryWords || scan.positionalBeforeFlag)) return null;
  } else if (scan.positionalCount > 1 && !queryWords) {
    return null;
  }
  const scope = scan.projectCount === 1 ? scan.projectFlag : scan.positional;
  if (scope === null) return null;
  return projectScopeTargetsRepo(scope, repo, cwd) ? scope : null;
}
