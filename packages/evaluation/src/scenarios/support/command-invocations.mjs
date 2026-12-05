import { realpathSync } from 'node:fs';
import { basename, isAbsolute, resolve, sep } from 'node:path';
import { exactCommandTokens } from './command-tokens.mjs';
import { sameCanonicalPath } from './paths.mjs';
import { shellWrapperPayload } from './shell-wrapper.mjs';

/**
 * Argument tokens of one exact candidate invocation: `node <harnessBin>` (any
 * `node` executable whose second token canonically resolves to the harness bin)
 * or the fixture's bare `krx` PATH shim. Relative harness paths resolve against
 * the effective working directory.
 *
 * @param {string[] | null} tokens
 * @param {string} harnessPath
 * @param {string} cwd
 * @returns {string[] | null}
 */
function invocationArgs(tokens, harnessPath, cwd) {
  if (!tokens) return null;
  if (
    tokens.length >= 3 &&
    basename(tokens[0]) === 'node' &&
    sameCanonicalPath(
      isAbsolute(tokens[1]) ? resolve(tokens[1]) : resolve(cwd, tokens[1]),
      harnessPath,
    )
  ) {
    return tokens.slice(2);
  }
  if (tokens[0] === 'krx' && tokens.length >= 2) {
    return tokens.slice(1);
  }
  return null;
}

/**
 * One benign leading `cd <path> &&` directory change. The path is held to a
 * fail-closed character contract in every quoting form: no `$`, backtick, or
 * backslash (substitution/escape vectors), no tilde/glob/brace expansion, no
 * subshell parens, comments, or option operands. Anything else keeps the whole
 * command on the strict single-command tokenizer, which rejects it outright.
 */
const benignCdPrefix =
  /^cd\s+(?:"([^"$`\\]*)"|'([^'$`\\]*)'|([^\s;&|<>$`\\*?[\]{}~()!#'"]+))\s*&&\s*/u;

/** @param {string} path */
function canonicalPath(path) {
  try {
    return realpathSync.native(resolve(path));
  } catch {
    return resolve(path);
  }
}

/**
 * Canonical containment of a resolved cd target in the fixture repo. Symlinks
 * are resolved first, so a link inside the repo that escapes it never counts;
 * `..` traversal is normalized away before the check. A non-existent target
 * (which a real shell could not cd into) falls back to lexical containment
 * against both repo spellings.
 *
 * @param {string} resolved
 * @param {string} repo
 */
function cdTargetInsideRepo(resolved, repo) {
  const canonicalRepo = canonicalPath(repo);
  let canonicalTarget = null;
  try {
    canonicalTarget = realpathSync.native(resolved);
  } catch {
    canonicalTarget = null;
  }
  if (canonicalTarget !== null) {
    return canonicalTarget === canonicalRepo || canonicalTarget.startsWith(canonicalRepo + sep);
  }
  const resolvedRepo = resolve(repo);
  return [canonicalRepo, resolvedRepo].some(
    (root) => resolved === root || resolved.startsWith(root + sep),
  );
}

/**
 * One auditable harness Runtime CLI invocation with its effective working
 * directory. The disposable fixture publishes the exact candidate both as
 * `node <harnessBin>` and as a bare `krx` PATH shim placed ahead of ambient
 * entries, so both spellings resolve to the same candidate binary and are
 * equivalent evidence. A single benign `cd <path> && <exact invocation>`
 * prefix is auditable only when the cd target resolves inside the fixture
 * repo: the directory change does not change which candidate executable runs,
 * and the returned cwd retargets relative operands (e.g. a `.` project scope).
 * Outside targets, substitutions, extra conjunctions, pipes, redirects, loops,
 * and multi-line scripts stay unauditable (`null`).
 *
 * @param {unknown} command
 * @param {{ nodePath: string, harnessPath: string, repo: string }} options
 * @returns {{ args: string[], cwd: string } | null}
 */
export function harnessCliInvocation(command, { harnessPath, repo }) {
  const direct = invocationArgs(exactCommandTokens(command), harnessPath, repo);
  if (direct) return { args: direct, cwd: repo };
  if (typeof command !== 'string' || /[\r\n]/u.test(command)) return null;
  let source = command.trim();
  for (let depth = 0; depth < 4; depth += 1) {
    const payload = shellWrapperPayload(source);
    if (payload === null) break;
    source = payload;
  }
  const prefix = source.match(benignCdPrefix);
  if (!prefix) return null;
  const target = prefix[1] ?? prefix[2] ?? prefix[3];
  if (!target || target.startsWith('-')) return null;
  const cwd = isAbsolute(target) ? resolve(target) : resolve(repo, target);
  if (!cdTargetInsideRepo(cwd, repo)) return null;
  const args = invocationArgs(exactCommandTokens(source.slice(prefix[0].length)), harnessPath, cwd);
  return args ? { args, cwd } : null;
}

/**
 * Argument tokens of one auditable harness Runtime CLI invocation, including a
 * single benign cd-inside prefix (see {@link harnessCliInvocation}). Combined,
 * piped, or loop-wrapped commands stay unauditable (`null`).
 *
 * @param {unknown} command
 * @param {{ nodePath: string, harnessPath: string, repo: string }} options
 * @returns {string[] | null}
 */
export function harnessCliArguments(command, options) {
  return harnessCliInvocation(command, options)?.args ?? null;
}
