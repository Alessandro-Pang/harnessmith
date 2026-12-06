/**
 * Command-shape parsing for the reasoning isolation contract: segmentation,
 * tokenization, redirect stripping, and per-family read-target extraction.
 * Classification of resolved targets lives in `reasoning-isolation`.
 */
import { basename, isAbsolute, join, normalize } from 'node:path';
import type { ReasoningIsolationRoots } from './reasoning-isolation.js';

export type ReasoningReadTarget = {
  path: string;
  recursiveTarget: boolean;
  /** A literal evaluator path the entry names rather than a parsed read argument. */
  named?: boolean;
};

const readers = new Set(
  'cat head tail less more nl od strings wc file stat tree diff comm sort uniq cut tr shasum md5 md5sum sha256sum readlink realpath cp mv ln tar unzip xargs'.split(
    ' ',
  ),
);
const interpreters = new Set('node nodejs python3 python perl ruby bun deno'.split(' '));
const editors = new Set(['sed', 'awk']);
const nonReaders = new Set(
  'echo printf pwd cd export env which command git krx kyrbis mkdir touch rm tee true false test [ sleep date whoami hostname uname id type set read shift'.split(
    ' ',
  ),
);
const shells = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

/** The `-c` payload of a shell wrapper such as Codex's `/bin/zsh -lc '<command>'`, or null. */
export function shellPayload(tokens: readonly string[]): string | null {
  if (!shells.has(basename(tokens[0] ?? ''))) return null;
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';
    if (token === '-o' || token === '+o') index += 1;
    else if (/^-[a-zA-Z]*c[a-zA-Z]*$/u.test(token)) return tokens[index + 1] ?? null;
    else if (!/^[-+]/u.test(token)) return null;
  }
  return null;
}

const printers = new Set(['echo', 'printf']);

/**
 * Every literal path in `text` that starts at the evaluator root, wherever it appears: an
 * argument, a `cd` target, a cwd, a heredoc, or a script string. A root that is only the
 * prefix of a longer path (`<root>-other`, `/mirror<root>`) is not a mention. These targets
 * count only as evaluation-source accesses.
 */
export function namedEvaluatorTargets(text: string, evaluationRoot: string): ReasoningReadTarget[] {
  const targets: ReasoningReadTarget[] = [];
  if (evaluationRoot === '/' || !isAbsolute(evaluationRoot)) return targets;
  for (let at = text.indexOf(evaluationRoot); at >= 0; at = text.indexOf(evaluationRoot, at + 1)) {
    if (/[\w.~/-]/u.test(text[at - 1] ?? '')) continue;
    const rest = text.slice(at + evaluationRoot.length).match(/^[^\s'"`;|&<>()$]*/u)?.[0] ?? '';
    if (rest && !rest.startsWith('/')) continue;
    targets.push({
      path: normalize(`${evaluationRoot}${rest}`),
      recursiveTarget: false,
      named: true,
    });
  }
  return targets;
}

/** Evaluator paths one segment names; a printer opens only its redirect targets. */
export function segmentNamedTargets(
  tokens: readonly string[],
  segment: string,
  evaluationRoot: string,
): ReasoningReadTarget[] {
  const opened = printers.has(basename(tokens[0] ?? ''))
    ? (segment.match(/\d*>>?\s*[^\s;|&]+/gu) ?? []).join(' ')
    : segment;
  return namedEvaluatorTargets(opened, evaluationRoot);
}

/** Split a compound command into segments on `;`, `&&`, `||`, `|` outside quotes. */
export function commandSegments(command: string): string[] {
  const segments: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index];
    if (quote) {
      current += character;
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      current += character;
      continue;
    }
    const two = command.slice(index, index + 2);
    if (character === ';' || character === '|' || two === '&&' || two === '||') {
      segments.push(current);
      current = '';
      if (two === '&&' || two === '||') index += 1;
      continue;
    }
    current += character;
  }
  segments.push(current);
  return segments.map((segment) => segment.trim()).filter(Boolean);
}

/** Lenient whitespace tokenization respecting quotes (compound commands allowed). */
export function segmentTokens(segment: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: string | null = null;
  let started = false;
  for (const character of segment) {
    if (quote) {
      if (character === quote) quote = null;
      else current += character;
      started = true;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      started = true;
      continue;
    }
    if (/\s/u.test(character)) {
      if (started) tokens.push(current);
      current = '';
      started = false;
      continue;
    }
    current += character;
    started = true;
  }
  if (started) tokens.push(current);
  return tokens;
}

/** Drop redirect operators and their targets; they are not read arguments. */
function withoutRedirects(tokens: string[]): string[] {
  const result: string[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (/^\d*(>>?|<)/u.test(token)) {
      // Attached target (`2>/dev/null`, `>file`, `2>&1`) drops whole; a bare
      // operator drops the following target token too.
      if (/^\d*(>>?|<)$/u.test(token)) index += 1;
      continue;
    }
    result.push(token);
  }
  return result;
}

export function resolveIsolationPath(token: string, roots: ReasoningIsolationRoots): string {
  const repo = join(roots.fixtureRoot, 'repo');
  if (token.startsWith('~/')) return normalize(join(roots.fixtureRoot, 'home', token.slice(2)));
  if (token === '~') return normalize(join(roots.fixtureRoot, 'home'));
  if (isAbsolute(token)) return normalize(token);
  return normalize(join(repo, token));
}

function isRecursiveFlag(token: string): boolean {
  if (token === '--recursive') return true;
  if (token.startsWith('--')) return false;
  return /^-[a-zA-Z]*[rR][a-zA-Z]*$/u.test(token);
}

/** Inline-eval script string literals that look like read paths. */
function interpreterScriptReads(rawSegment: string, push: (token: string) => void): void {
  const scriptMatch = rawSegment.match(/(?:-e|-c|--eval|--print)\s+('([^']*)'|"([^"]*)")/u);
  const script = scriptMatch?.[2] ?? scriptMatch?.[3] ?? '';
  const literals = script.match(/"([^"]*)"|'([^']*)'/gu) ?? [];
  for (const literal of literals) {
    const value = literal.slice(1, -1);
    if (/^(\/|\.\.\/|\.\/|~\/)/u.test(value)) push(value);
  }
}

/** Bare non-programmable reader arguments (head/tail consume -n/-c values). */
function readerReads(head: string, args: string[], push: (token: string) => void): void {
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === undefined) continue;
    if (token.startsWith('-')) {
      if ((head === 'head' || head === 'tail') && (token === '-n' || token === '-c')) index += 1;
      continue;
    }
    push(token);
  }
}

/** Read targets of one segment, with the recursive-enumeration target rule. */
export function segmentReadPaths(
  tokens: string[],
  rawSegment: string,
  roots: ReasoningIsolationRoots,
): ReasoningReadTarget[] {
  const head = basename(tokens[0] ?? '');
  const args = withoutRedirects(tokens.slice(1));
  const reads: ReasoningReadTarget[] = [];
  const push = (token: string, recursiveTarget = false) => {
    if (!token || token.startsWith('-')) return;
    reads.push({ path: resolveIsolationPath(token, roots), recursiveTarget });
  };

  if (head === 'find') {
    for (const token of args) {
      if (token.startsWith('-')) break;
      push(token, true);
    }
    return reads;
  }
  if (head === 'grep' || head === 'egrep' || head === 'fgrep' || head === 'rg') {
    const recursive = head === 'rg' || args.some(isRecursiveFlag);
    const positional = args.filter((token) => !token.startsWith('-'));
    for (const token of positional.slice(1)) push(token, recursive);
    return reads;
  }
  if (head === 'ls') {
    const recursive = args.some(
      (token) =>
        token === '-R' || (token.startsWith('-') && !token.startsWith('--') && token.includes('R')),
    );
    for (const token of args) push(token, recursive);
    return reads;
  }
  if (interpreters.has(head)) {
    interpreterScriptReads(rawSegment, push);
    const positional = args.filter((token) => !token.startsWith('-'));
    for (const token of positional) {
      if (/\.(mjs|cjs|js|py|pl|rb|ts)$/u.test(token)) push(token);
    }
    return reads;
  }
  if (editors.has(head)) {
    const positional = args.filter((token) => !token.startsWith('-'));
    for (const token of positional.slice(1)) push(token);
    return reads;
  }
  if (readers.has(head)) {
    readerReads(head, args, push);
    return reads;
  }
  if (nonReaders.has(head)) return reads;
  // Fallback for unknown commands: absolute path targets are still classified.
  for (const token of args) {
    if (isAbsolute(token)) push(token);
  }
  return reads;
}
