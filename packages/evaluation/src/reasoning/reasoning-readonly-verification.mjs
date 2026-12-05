/**
 * Host-neutral provable read-only verification contract. A post-write check such
 * as a compound `cd && node -e && cat`, a multi-line or heredoc interpreter
 * script, a with-args `node -e '...' <file> 2>&1 || true`, or a bounded
 * `cat; echo; wc` is a legitimate read-only verification, not an artifact
 * mutation. This module proves read-only-ness with a strict parser so the
 * result-write contract does not fail a genuine write closed. Anything it cannot
 * prove read-only stays fail-closed elsewhere. It never proves a WRITE; it only
 * establishes that a command cannot mutate the artifact. Shared verbatim by every
 * Host observer and the independent scorer.
 *
 * Proof rules: every segment of a compound must be a non-mutating reader, a
 * no-op, a read-only git subcommand, or an inline-eval/heredoc script that has a
 * read capability and no mutation capability. Output redirects to a real file,
 * in-place/edit flags, and programmable editors are never read-only.
 */

import { commandSubstitutionPayloads } from '../scenarios/support/command-substitutions.mjs';
import { jsScriptReadOnly, pythonScriptReadOnly } from './reasoning-inline-script-safety.mjs';
import {
  looseTokens,
  splitSegments,
  stripSafeRedirects,
} from './reasoning-readonly-command-shape.mjs';

/** @type {Record<string, string[]>} */
const evalFlags = {
  node: ['-e', '--eval'],
  bun: ['-e', '--eval'],
  deno: ['eval'],
  python: ['-c'],
  python3: ['-c'],
};

/**
 * Extract the inline-eval script from a segment (multi-line / with-args allowed).
 * @param {string[]} tokens
 * @returns {{ interpreter: string, script: string } | null}
 */
function inlineEvalScript(tokens) {
  const head = tokens[0] ?? '';
  const flags = evalFlags[head];
  if (!flags) return null;
  const flagIndex = tokens.findIndex((token, index) => index > 0 && flags.includes(token));
  if (flagIndex < 0 || flagIndex + 1 >= tokens.length) return null;
  const script = tokens[flagIndex + 1];
  if (script === undefined) return null;
  return { interpreter: head, script };
}

/**
 * Extract a heredoc script: `interpreter [-] <<'DELIM' ... DELIM`.
 * @param {string} segment
 * @returns {{ interpreter: string, script: string } | null}
 */
function heredocScript(segment) {
  const match = segment.match(
    /^([a-z0-9]+)\s+(?:-\s+)?<<\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2\s*\n([\s\S]*?)\n\3\s*$/u,
  );
  if (!match) return null;
  const interpreter = match[1];
  const script = match[4];
  if (interpreter === undefined || script === undefined) return null;
  if (!evalFlags[interpreter]) return null;
  return { interpreter, script };
}

const safeReaders = new Set(
  'cat head tail less more nl od xxd strings wc file jq stat diff comm sort uniq cut tr shasum md5 md5sum sha256sum readlink realpath ls grep egrep fgrep rg test [ echo printf pwd dirname basename which type date whoami hostname uname id true false cd sleep'.split(
    ' ',
  ),
);
const readOnlyGitSubcommands = new Set(['status', 'log', 'ls-files', 'rev-parse', 'diff', 'show']);
const executableGitOptions = new Set(['-p', '--paginate', '--ext-diff', '--textconv']);
const writeFlags = new Set(['-o', '--output', '-i', '--in-place']);
/** @param {string} token */
function isWriteFlag(token) {
  return writeFlags.has(token) || token.startsWith('--output=') || token.startsWith('--in-place=');
}
// Only the observed data-file channel is inert enough for inline validators. Every
// other environment assignment stays unproven; Git/readers can turn variables such as
// GIT_PAGER, PAGER, GIT_EXTERNAL_DIFF, LESSOPEN, or PATH into executable behavior.
const inertInlineEvalEnvironment = new Set(['SCHEMA']);

/**
 * Git options that can execute a pager, external diff, or textconv command.
 * Shared with result-mutation classification so rejection and invalidation agree.
 * @param {string[]} tokens
 */
export function hasExecutableGitReadOption(tokens) {
  return tokens[0] === 'git' && tokens.some((token) => executableGitOptions.has(token));
}

/**
 * The read-only git subcommand of a segment, or null. Skips a `-C <path>` value.
 * @param {string[]} tokens
 */
function gitSubcommand(tokens) {
  const args = tokens.slice(1).filter((token) => !token.startsWith('-'));
  const cIndex = tokens.indexOf('-C');
  return (cIndex >= 0 ? args[1] : args[0]) ?? '';
}

/**
 * Read-only shell control segments. Conditions are restricted to `[`/`test`, command substitutions
 * recurse through the same proof, and every then/else body is checked independently. This accepts
 * genuine `if [ "$(cat file)" = … ]; then …` verification without hiding a mutating branch.
 * @param {string} segment
 * @returns {boolean | null} null when the segment is not a supported control keyword.
 */
function controlSegmentReadOnly(segment) {
  const tokens = looseTokens(segment);
  const head = tokens?.[0];
  if (head === 'fi') return tokens?.length === 1;
  if (head === 'then' || head === 'else') {
    const body = segment.slice(head.length).trim();
    return body ? segmentReadOnly(body) : false;
  }
  if (head !== 'if') return null;
  const condition = segment.slice(head.length).trim();
  // splitSegments intentionally preserves ordinary newlines inside a control condition. Reject
  // them here so a second command cannot hide between the condition and its closing bracket.
  if (/[\r\n]/u.test(condition)) return false;
  const conditionTokens = looseTokens(condition);
  if (!conditionTokens || !['[', 'test'].includes(conditionTokens[0] ?? '')) return false;
  if (conditionTokens[0] === '[' && conditionTokens.at(-1) !== ']') return false;
  return commandSubstitutionPayloads(condition).every((payload) =>
    isProvableReadOnlyVerification(payload),
  );
}

/**
 * Classify one cleaned segment as read-only.
 * @param {string} segment
 */
function segmentReadOnly(segment) {
  const heredoc = heredocScript(segment);
  if (heredoc) {
    return heredoc.interpreter.startsWith('python')
      ? pythonScriptReadOnly(heredoc.script)
      : jsScriptReadOnly(heredoc.script);
  }
  const cleaned = stripSafeRedirects(segment);
  if (cleaned === null) return false;
  const parsedTokens = looseTokens(cleaned);
  if (!parsedTokens || parsedTokens.length === 0) return false;
  const tokens = [...parsedTokens];
  // Environment prefixes are recognized only for the proven data-only inline-eval
  // channel. They never turn Git, a shell reader, or another interpreter into read-only.
  while (
    tokens.length > 0 &&
    /^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[0] ?? '') &&
    inertInlineEvalEnvironment.has((tokens[0] ?? '').split('=', 1)[0] ?? '')
  ) {
    tokens.shift();
  }
  if (tokens.length === 0) return false;
  const control = controlSegmentReadOnly(cleaned);
  if (control !== null) return control;
  const head = tokens[0] ?? '';
  if (head.includes('/')) return false; // absolute heads stay fail-closed elsewhere
  if (tokens.some(isWriteFlag)) return false;
  // Substitutions are executable shell segments even when nested inside an otherwise safe reader.
  // Recurse at every depth; checking only an `if` condition's immediate payload would hide
  // `cat "$(cp prewritten artifact)"` and similar mutations.
  if (
    !commandSubstitutionPayloads(cleaned).every((payload) =>
      isProvableReadOnlyVerification(payload),
    )
  ) {
    return false;
  }
  const evalScript = inlineEvalScript(tokens);
  if (tokens.length !== parsedTokens.length && !evalScript) return false;
  if (head === 'git') {
    if (hasExecutableGitReadOption(tokens)) return false;
    return readOnlyGitSubcommands.has(gitSubcommand(tokens));
  }
  if (evalScript) {
    return evalScript.interpreter.startsWith('python')
      ? pythonScriptReadOnly(evalScript.script)
      : jsScriptReadOnly(evalScript.script);
  }
  return safeReaders.has(head);
}

/**
 * True when the whole command (single or compound) is provably read-only. Every
 * segment must be read-only; an empty/unparseable command is not. This never
 * proves a write — it only proves the command cannot mutate the artifact.
 * @param {unknown} command
 */
export function isProvableReadOnlyVerification(command) {
  if (typeof command !== 'string' || command.length === 0) return false;
  const segments = splitSegments(command);
  if (!segments || segments.length === 0) return false;
  return segments.every((segment) => segmentReadOnly(segment));
}

/**
 * True when any segment is an inline-eval or heredoc interpreter form (a script
 * the parser can extract), regardless of read-only-ness. Used to distinguish an
 * analyzable script mutation (known) from a genuinely unanalyzable command
 * (unknown). Never proves a write or a read.
 * @param {unknown} command
 */
export function hasInlineEvalScript(command) {
  if (typeof command !== 'string' || command.length === 0) return false;
  const segments = splitSegments(command);
  if (!segments || segments.length === 0) return false;
  return segments.some((segment) => {
    if (heredocScript(segment)) return true;
    const cleaned = stripSafeRedirects(segment);
    if (cleaned === null) return false;
    const tokens = looseTokens(cleaned);
    if (!tokens || tokens.length === 0) return false;
    return inlineEvalScript(tokens) !== null;
  });
}
