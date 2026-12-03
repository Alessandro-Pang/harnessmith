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
import {
  looseTokens,
  splitSegments,
  stripSafeRedirects,
} from './reasoning-readonly-command-shape.mjs';

const jsMutationHints = [
  'writeFile',
  'appendFile',
  'createWriteStream',
  'writeTextFile',
  'copyFile',
  'rename',
  'unlink',
  'truncate',
  'rmSync',
  'rmdirSync',
  'openSync',
  'symlinkSync',
  'linkSync',
  'mkdirSync',
  'chmodSync',
  'chownSync',
  'utimesSync',
  'fs.rm',
  'fs.promises',
];
const jsReadHints = [
  'readFileSync',
  'readFile',
  'createReadStream',
  'readSync',
  'readdirSync',
  'statSync',
  'existsSync',
  'accessSync',
  'lstatSync',
  'fstatSync',
  'readlinkSync',
  'realpathSync',
];
const pythonMutationHints = [
  'write_text',
  'write_bytes',
  'os.remove',
  'os.rename',
  'os.unlink',
  'os.mkdir',
  'os.makedirs',
  'shutil',
  'os.chmod',
  'os.system',
  'subprocess',
];
const pythonReadHints = ['read(', 'json.load'];

/**
 * True when a JS script is a provable no-op: after removing string literals and
 * the `require("fs")` import it has no function call, member access, or bracket
 * call left, so it can only declare/assign variables and cannot perform I/O. A
 * dummy printer (`console.log(…)`) or any mutation keeps a call/member access and
 * is never a no-op. Static `import`/`export` (module side effects) are rejected.
 * @param {string} script
 */
function jsScriptIsNoOp(script) {
  let code = script.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gu, '');
  if (/\b(?:import|export)\b/u.test(code)) return false;
  code = code.replace(/require\s*\(\s*\)/gu, '');
  return !/[A-Za-z_$][\w$]*\s*\(|\.\s*[A-Za-z_$][\w$]*|\]\s*\(/u.test(code);
}

/**
 * True when a JS script has a read capability and no mutation capability. A
 * `require('….json')` load is a read of that JSON file (Node parses it without
 * executing guest code), so it counts as a read capability alongside the fs
 * read APIs. A provable no-op (variable declarations only) cannot mutate either.
 * @param {string} script
 */
function jsScriptReadOnly(script) {
  if (jsMutationHints.some((hint) => script.includes(hint))) return false;
  if (/write\s*\(|\.write\b/u.test(script)) return false;
  if (/require\s*\(\s*['"][^'"]*\.json['"]\s*\)/u.test(script)) return true;
  if (jsReadHints.some((hint) => script.includes(hint))) return true;
  return jsScriptIsNoOp(script);
}

/**
 * True when a Python script reads and never opens for write/append or mutates.
 * @param {string} script
 */
function pythonScriptReadOnly(script) {
  if (/open\s*\([^)]*,\s*(?:mode\s*=\s*)?['"][wax]/u.test(script)) return false;
  if (/\.write\s*\(|\.writelines\s*\(/u.test(script)) return false;
  if (pythonMutationHints.some((hint) => script.includes(hint))) return false;
  const hasOpenRead = /open\s*\([^)]*\)/u.test(script);
  const hasReadCall = pythonReadHints.some((hint) => script.includes(hint));
  return hasOpenRead || hasReadCall;
}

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
  'cat head tail less more nl od xxd strings wc file stat diff comm sort uniq cut tr shasum md5 md5sum sha256sum readlink realpath ls grep egrep fgrep rg test [ echo printf pwd dirname basename which command type date whoami hostname uname id true false cd sleep'.split(
    ' ',
  ),
);
const readOnlyGitSubcommands = new Set(['status', 'log', 'ls-files', 'rev-parse', 'diff', 'show']);
const writeFlags = new Set(['-o', '--output', '-i', '--in-place', '--in-place=']);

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
  const tokens = looseTokens(cleaned);
  if (!tokens || tokens.length === 0) return false;
  const head = tokens[0] ?? '';
  if (head.includes('/')) return false; // absolute heads stay fail-closed elsewhere
  if (tokens.some((token) => writeFlags.has(token))) return false;
  if (head === 'git') return readOnlyGitSubcommands.has(gitSubcommand(tokens));
  const evalScript = inlineEvalScript(tokens);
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
