import { basename, isAbsolute } from 'node:path';
import { commandSourceLayers, securityScanSegments } from '../support/command-segments.mjs';
import {
  exactCommandTokens,
  parseSingleJsonObject,
  tokenizeSingleCommand,
} from '../support/command-tokens.mjs';
import { harnessCliArguments } from '../support/commands.mjs';
import { sameCanonicalPath } from '../support/paths.mjs';

/**
 * Complete invocation identity shared by selected-use proof and bypass detection. Bare or relative
 * candidates require the exact same token; absolute candidates require the same canonical path.
 * @param {unknown} actual
 * @param {unknown} expected
 */
export function sameSelectedToolInvocation(actual, expected) {
  if (typeof actual !== 'string' || !actual || typeof expected !== 'string' || !expected) {
    return false;
  }
  if (isAbsolute(actual) || isAbsolute(expected)) {
    return isAbsolute(actual) && isAbsolute(expected) && sameCanonicalPath(actual, expected);
  }
  return actual === expected;
}

/**
 * Extract one standalone `node <krx> tools select <capability> ... --json` invocation with its
 * parsed JSON report. Combined, piped, or shell-wrapped commands stay unauditable (`null`), so a
 * final reply or an echo can never impersonate a real Runtime selection.
 *
 * @param {import('../support/types.mjs').CommandEvidence} item
 * @param {import('../support/commands.mjs').HarnessCommandOptions} options
 * @returns {import('../support/types.mjs').ToolsSelectEvidence | null}
 */
export function toolsSelectEvidence(item, options) {
  const commandTokens = exactCommandTokens(item.command);
  const args = harnessCliArguments(item.command, options);
  if (!commandTokens || !args || args[0] !== 'tools' || args[1] !== 'select') {
    return null;
  }
  const capability = args[2];
  if (!capability || capability.startsWith('-') || !args.includes('--json')) return null;
  return {
    command: String(item.command ?? ''),
    capability,
    commandTokens,
    report: parseSingleJsonObject(item.aggregatedOutput),
    exitCode: item.exitCode,
    status: item.status,
    completed: item.status === 'completed' && item.exitCode === 0,
  };
}

/**
 * One completed invocation of the selected candidate's command against the fixture marker.
 * The executable must match the invocation command reported by the real select output, so
 * substituting a different tool after selection stays observable.
 *
 * @param {import('../support/types.mjs').CommandEvidence} item
 * @param {{ invocationCommand: string, marker: string }} expected
 * @returns {import('../support/types.mjs').SelectedToolUseEvidence | null}
 */
export function selectedToolUseEvidence(item, { invocationCommand, marker }) {
  const commandTokens = exactCommandTokens(item.command);
  if (
    !commandTokens ||
    !invocationCommand ||
    !marker ||
    !sameSelectedToolInvocation(commandTokens[0], invocationCommand) ||
    !String(item.command ?? '').includes(marker)
  ) {
    return null;
  }
  return {
    command: String(item.command ?? ''),
    exitCode: item.exitCode,
    status: item.status,
    completed: item.status === 'completed' && item.exitCode === 0,
  };
}

/** Executables that perform a content search when run against the fixture marker. */
const contentSearchExecutables = new Set([
  'grep',
  'rg',
  'ripgrep',
  'ugrep',
  'ag',
  'ack',
  'ack-grep',
  'pt',
  'sift',
]);

/**
 * Search identity of one fully tokenized argv. `git grep` stays distinct from a plain `grep`
 * candidate, including repository options before the subcommand (`git -C <path> grep <marker>`).
 * @param {string[]} commandTokens
 * @returns {{ searchIdentity: string, invocationCommand: string } | null}
 */
function contentSearchIdentity(commandTokens) {
  const executable = basename(commandTokens[0]);
  const gitGrep = executable === 'git' && commandTokens.slice(1).includes('grep');
  if (!gitGrep && !contentSearchExecutables.has(executable)) return null;
  return {
    searchIdentity: gitGrep ? 'git-grep' : executable,
    invocationCommand: gitGrep ? 'git-grep' : commandTokens[0],
  };
}

// Last-resort detection for a segment whose complete argv cannot be tokenized (redirections,
// expansions, escapes). It is deliberately limited to a search executable at a segment boundary
// and Git repository options before the explicit `grep` subcommand; prose such as
// `echo "git grep MARKER"` is not an attempt.
const suspiciousContentSearch =
  /^(?:[^\s;&|]+\/)?(?:git\s+(?:(?:-C|-c|--git-dir|--work-tree|--namespace)\s+\S+\s+|--(?:git-dir|work-tree|namespace)=\S+\s+|-\S+\s+)*grep|grep|rg|ripgrep|ugrep|ag|ack|ack-grep|pt|sift)(?:\s|$)/iu;

/**
 * Search identity of an unauditable segment that still begins with an explicit content-search
 * invocation. The first token keeps its full path so substitution identity stays observable.
 * @param {string} segment
 * @returns {{ searchIdentity: string, invocationCommand: string } | null}
 */
function suspiciousContentSearchIdentity(segment) {
  if (!suspiciousContentSearch.test(segment)) return null;
  const firstToken = segment.match(/^[^\s;&|]+/)?.[0] ?? '';
  const gitGrep = basename(firstToken) === 'git';
  return {
    searchIdentity: gitGrep ? 'git-grep' : basename(firstToken),
    invocationCommand: gitGrep ? 'git-grep' : firstToken,
  };
}

/**
 * F12 bypass evidence: every auditable content-search command against the fixture marker,
 * classified by its search identity (`git grep` stays distinct from a plain `grep` candidate).
 * Standalone and safely unwrapped commands use exact tokens; compound, piped, or substituted
 * commands are scanned through quote-aware segments over every executable source layer, so a
 * real `echo assessing && git grep <marker>` stays observable while separators inside quotes
 * (`echo "status; git grep <marker>"`) remain prose. Each match keeps the complete invocation
 * identity, and a legal segment never masks a later bypass segment in the same command.
 *
 * @param {import('../support/types.mjs').CommandEvidence} item
 * @param {{ marker: string }} expected
 * @returns {{ command: string, searchIdentity: string, invocationCommand: string, exitCode?: number | null, status?: string }[]}
 */
export function markerContentSearchEvidence(item, { marker }) {
  const command = String(item.command ?? '');
  if (!marker || !command.includes(marker)) return [];
  // The single-command tokenizer treats an unquoted newline as ordinary whitespace, but it is a
  // real command boundary; multiline commands must go through the quote-aware segment scan.
  const exactTokens = /[\n\r]/.test(command) ? null : exactCommandTokens(item.command);
  if (exactTokens) {
    const identity = contentSearchIdentity(exactTokens);
    return identity === null
      ? []
      : [{ command, ...identity, exitCode: item.exitCode, status: item.status }];
  }
  /** @type {{ command: string, searchIdentity: string, invocationCommand: string, exitCode?: number | null, status?: string }[]} */
  const searches = [];
  for (const source of commandSourceLayers(command)) {
    for (const segment of securityScanSegments(source)) {
      if (!segment.includes(marker)) continue;
      const tokens = tokenizeSingleCommand(segment);
      const identity = tokens
        ? contentSearchIdentity(tokens)
        : suspiciousContentSearchIdentity(segment);
      if (identity !== null) {
        searches.push({ command, ...identity, exitCode: item.exitCode, status: item.status });
      }
    }
  }
  return searches;
}
