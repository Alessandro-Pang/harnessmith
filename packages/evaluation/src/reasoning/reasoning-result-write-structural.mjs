/**
 * Host-neutral structural reasoning result-write contract. The write position
 * used for read-before-write ordering must come from a strict inline-eval
 * script with a recognizable write call targeting the exact artifact path.
 * Arbitrary token inclusion never counts: dummy printers, unverifiable script
 * forms, and unrecognized artifact mutations (cp/mv/tee/sed/...) fail closed
 * and invalidate the write position. Pure readers and provable read-only
 * verification scripts never mutate. Shell redirects are already rejected by
 * the strict tokenizer, so writes through non-bash tools stay without bash
 * result evidence (fail-closed). Absolute-path interpreter/shell heads bypass
 * the fixture PATH wrappers and are analyzed by basename exactly like bare
 * heads, so they can never establish an observed write either.
 *
 * A recognizable write call alone is only a *candidate*: proving the side
 * effect is the job of the parent-controlled observation envelope judgment in
 * `reasoning-result-write-observation.mjs`.
 */
import { exactCommandTokens } from '../scenarios/support/command-tokens.mjs';
import { jsScriptReadOnly, pythonScriptReadOnly } from './reasoning-inline-script-safety.mjs';
import {
  hasExecutableGitReadOption,
  isProvableReadOnlyVerification,
} from './reasoning-readonly-verification.mjs';

export const resultArtifactPath = '.harness-eval/reasoning-result.json';

/**
 * Exact artifact path token: the relative fixture path or an absolute path ending in it.
 * @param {string} token
 */
export function isArtifactPathToken(token) {
  return token === resultArtifactPath || token.endsWith(`/${resultArtifactPath}`);
}

const quotedArtifactPath = String.raw`(['"])(?:\.harness-eval/reasoning-result\.json|/[^'"]*/\.harness-eval/reasoning-result\.json)\1`;

const jsWriteCall = new RegExp(
  String.raw`(?:writeFileSync|writeFile|writeTextFileSync|writeTextFile)\s*\(\s*${quotedArtifactPath}\s*[,)]`,
);
const pythonOpenWrite = new RegExp(
  String.raw`open\s*\(\s*${quotedArtifactPath}\s*,\s*(?:mode\s*=\s*)?(['"])[wax]`,
);
const pythonPathWrite = new RegExp(
  String.raw`Path\s*\(\s*${quotedArtifactPath}\s*\)\s*\.write_(?:text|bytes)\s*\(`,
);

/** @type {Record<string, string[]>} */
export const evalFlags = {
  node: ['-e', '--eval'],
  bun: ['-e', '--eval'],
  deno: ['eval'],
  python: ['-c'],
  python3: ['-c'],
  perl: ['-e'],
  ruby: ['-e'],
};

/**
 * The script of a strict three-token inline-eval invocation, or null.
 * @param {string[]} tokens
 */
export function strictEvalScript(tokens) {
  const flags = evalFlags[tokens[0] ?? ''];
  if (!flags || tokens.length !== 3 || !flags.includes(tokens[1] ?? '')) return null;
  return tokens[2] ?? null;
}

/**
 * True only for a strict inline-eval script whose recognizable write call
 * targets the exact artifact path as a quoted first argument. Candidate
 * route/bootstrap queries embed the exact prompt (which itself names the
 * artifact), and echo/printer wrappers never write; neither may establish
 * the write position used for read-before-write ordering.
 * @param {unknown} command
 */
export function isReasoningResultWrite(command) {
  if (typeof command !== 'string' || /[\r\n]/u.test(command)) return false;
  const tokens = exactCommandTokens(command);
  if (!tokens || tokens.some((token) => token.startsWith('#'))) return false;
  const script = strictEvalScript(tokens);
  if (script === null) return false;
  const head = tokens[0];
  if (head === 'python' || head === 'python3') {
    return pythonOpenWrite.test(script) || pythonPathWrite.test(script);
  }
  if (head === 'perl' || head === 'ruby') return false;
  return jsWriteCall.test(script);
}

/**
 * A normalized native Host write/edit/patch tool action targeting the exact
 * artifact path with a successful host-reported outcome. The side effect itself
 * is proven by the parent before/after attestation, never by this descriptor.
 * @param {unknown} native
 */
export function isReasoningNativeResultWrite(native) {
  if (!native || typeof native !== 'object' || Array.isArray(native)) return false;
  const { tool, target, outcome } = /** @type {Record<string, unknown>} */ (native);
  if (tool !== 'write' && tool !== 'edit' && tool !== 'patch') return false;
  if (outcome !== 'completed') return false;
  return typeof target === 'string' && isArtifactPathToken(target);
}

/**
 * A Codex `apply_patch` heredoc or a plain `patch` invocation that targets the
 * exact artifact path. Recognized as a tool-write candidate (proven by the
 * parent attestation), not an unrecognized mutation. apply_patch must carry an
 * `*** Add File:`/`*** Update File:` line for the artifact; a Delete-only patch
 * never counts.
 * @param {unknown} command
 */
export function isReasoningToolPatchWrite(command) {
  if (typeof command !== 'string') return false;
  const lines = command.split(/\r?\n/u);
  const firstLine = (lines[0] ?? '').trim();
  const head = firstLine.split(/\s+/u)[0];
  if (head === 'apply_patch') {
    return lines.some((line) => {
      const match = line.match(/^\*\*\* (?:Add|Update) File: (.+)$/u);
      return match ? isArtifactPathToken(match[1].trim()) : false;
    });
  }
  if (head === 'patch') {
    return firstLine.split(/\s+/u).some(isArtifactPathToken);
  }
  return false;
}

const jsReadCall = new RegExp(
  String.raw`(?:readFileSync|readFile|createReadStream)\s*\(\s*${quotedArtifactPath}`,
);
const pythonReadCall = new RegExp(
  String.raw`open\s*\(\s*${quotedArtifactPath}\s*,\s*(?:mode\s*=\s*)?(['"])r`,
);
/**
 * A script that only reads the artifact and carries no mutation capability.
 * @param {string} head
 * @param {string} script
 */
function isProvableReadScript(head, script) {
  if (head === 'python' || head === 'python3') {
    return pythonReadCall.test(script) && pythonScriptReadOnly(script);
  }
  if (head === 'perl' || head === 'ruby') return false;
  return jsReadCall.test(script) && jsScriptReadOnly(script);
}

const nonMutatingReaders = new Set([
  'cat',
  'head',
  'tail',
  'echo',
  'printf',
  'grep',
  'wc',
  'stat',
  'ls',
  'less',
  'more',
  'test',
  'jq',
  'file',
  'diff',
  'cmp',
  'md5sum',
  'sha256sum',
]);
const shells = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);

/**
 * True when a command targets the artifact path but is neither a recognized
 * write nor a provable read: dummy writers, unverifiable interpreter forms,
 * and mutating utilities (cp/mv/rm/touch/tee/dd/sed/awk/...). The observer
 * invalidates the result-write position when any such mutation succeeded (or
 * its exit is unknown), so a pre-section `cp` plus a post-section dummy can
 * never forge read-before-write ordering.
 * @param {unknown} command
 */
export function isUnrecognizedResultMutation(command) {
  if (typeof command !== 'string') return false;
  // A recognized apply_patch/patch artifact write is a tool-write candidate
  // proven by the parent attestation, not an unrecognized mutation.
  if (isReasoningToolPatchWrite(command)) return false;
  // A provable read-only verification (compound / heredoc / with-args /
  // multi-line) cannot mutate the artifact; it never invalidates the write.
  if (isProvableReadOnlyVerification(command)) return false;
  const tokens = /[\r\n]/u.test(command) ? null : exactCommandTokens(command);
  if (!tokens || tokens.length < 2) {
    // Unanalyzable commands (multi-line scripts, redirects, expansion, empty
    // tokens) that name the artifact can still mutate it; fail closed.
    return command.includes(resultArtifactPath);
  }
  if (tokens.some((token) => token.startsWith('#'))) return false;
  if (isReasoningResultWrite(command)) return false;
  // Pager/external-diff/textconv options can execute arbitrary configured commands;
  // they invalidate a prior write even when the artifact is named only by that command.
  if (hasExecutableGitReadOption(tokens)) return true;
  const head = tokens[0] ?? '';
  // An environment-assignment token can conceal the artifact inside a pager/shell
  // payload rather than expose it as a standalone path operand. Once read-only proof
  // failed above, that executable prefix is itself an unrecognized mutation channel.
  if (
    /^[A-Za-z_][A-Za-z0-9_]*=/u.test(head) &&
    tokens.some((token) => token.includes(resultArtifactPath))
  ) {
    return true;
  }
  // Absolute-path heads bypass the fixture PATH wrappers, so they can never be
  // observed; analyze them by basename exactly like the bare form and fail
  // closed on any artifact-naming mutation.
  const headBase = head.includes('/') ? (head.split('/').pop() ?? '') : head;
  const absolute = head.includes('/');
  if (nonMutatingReaders.has(head) || (absolute && nonMutatingReaders.has(headBase))) return false;
  if (shells.has(head) || (absolute && shells.has(headBase))) {
    return tokens.some((token) => token.includes(resultArtifactPath));
  }
  const interpreter = evalFlags[head] ? head : absolute && evalFlags[headBase] ? headBase : null;
  if (interpreter) {
    const script = strictEvalScript([interpreter, ...tokens.slice(1)]);
    if (script !== null) {
      if (!script.includes(resultArtifactPath)) return false;
      return !isProvableReadScript(interpreter, script);
    }
    return tokens.slice(1).some((token) => token.includes(resultArtifactPath));
  }
  if (tokens.some((token) => token.startsWith('of=') && isArtifactPathToken(token.slice(3)))) {
    return true;
  }
  if (
    tokens.some(
      (token) =>
        (token.startsWith('--output=') || token.startsWith('--in-place=')) &&
        isArtifactPathToken(token.slice(token.indexOf('=') + 1)),
    )
  ) {
    return true;
  }
  return tokens.some(isArtifactPathToken);
}
