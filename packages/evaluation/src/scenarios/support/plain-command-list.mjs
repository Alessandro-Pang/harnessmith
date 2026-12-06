import { shellWrapperPayload } from './shell-wrapper.mjs';

/**
 * @typedef {{ step: number, words: string[], writes: string[] }} PlainCommand
 * @typedef {'sequence' | 'and-or' | 'pipe' | 'write' | 'read' | 'duplicate' | 'unreadable'} OperatorKind
 * @typedef {{ type: 'word', value: string, quoted: boolean } | { type: 'operator', kind: OperatorKind }} ShellToken
 */

/** Unquoted characters whose shell meaning cannot be read off the text. */
const unreadableCharacters = new Set('&`\\$(){}*?[]~!#');
const redirectKinds = new Set(['write', 'read', 'duplicate']);

/** @type {{ text: string, kind: OperatorKind }[]} longest first */
const operators = [
  { text: '&>>', kind: 'write' },
  { text: '&&', kind: 'and-or' },
  { text: '||', kind: 'and-or' },
  { text: '&>', kind: 'write' },
  { text: '>>', kind: 'write' },
  { text: '>|', kind: 'write' },
  { text: '>&', kind: 'duplicate' },
  { text: '|&', kind: 'unreadable' },
  { text: '<<', kind: 'unreadable' },
  { text: '<>', kind: 'unreadable' },
  { text: '<&', kind: 'unreadable' },
  { text: ';', kind: 'sequence' },
  { text: '\n', kind: 'sequence' },
  { text: '|', kind: 'pipe' },
  { text: '>', kind: 'write' },
  { text: '<', kind: 'read' },
];

/**
 * Split a plain shell command list into simple commands for file-provenance checks. Unlike
 * safeCommandSegments, pipes and redirections are modelled: steps are separated by `;`, `&&`,
 * `||` or newlines, `|` joins the commands of one step, and output redirect targets are kept per
 * command. Returns null for anything whose effect cannot be read off the text (expansion,
 * substitution, globs, subshells, background jobs, heredocs, escapes). Exact shell-wrapper
 * payloads are unwrapped.
 * @param {unknown} command
 * @returns {PlainCommand[] | null}
 */
export function plainCommandList(command) {
  const source = String(command ?? '').trim();
  const payload = shellWrapperPayload(source);
  if (payload !== null) return plainCommandList(payload);
  const tokens = shellTokens(source);
  return tokens ? assembleCommands(tokens) : null;
}

/**
 * @param {string} source
 * @returns {ShellToken[] | null}
 */
function shellTokens(source) {
  /** @type {ShellToken[]} */
  const tokens = [];
  /** @type {{ value: string, quoted: boolean } | null} */
  let word = null;
  /** @param {string} text @param {boolean} quoted */
  const append = (text, quoted) => {
    word = { value: `${word?.value ?? ''}${text}`, quoted: quoted || (word?.quoted ?? false) };
  };
  /** @param {boolean} beforeRedirect */
  const flush = (beforeRedirect) => {
    // An unquoted all-digit word directly before a redirect is its file descriptor.
    const fileDescriptor = beforeRedirect && word && !word.quoted && /^\d+$/u.test(word.value);
    if (word && !fileDescriptor) tokens.push({ type: 'word', ...word });
    word = null;
  };
  let index = 0;
  while (index < source.length) {
    const character = source[index];
    if (character === '"' || character === "'") {
      const end = source.indexOf(character, index + 1);
      const content = end < 0 ? '' : source.slice(index + 1, end);
      if (end < 0 || (character === '"' && /[`\\$]/u.test(content))) return null;
      append(content, true);
      index = end + 1;
      continue;
    }
    if (character === ' ' || character === '\t') {
      flush(false);
      index += 1;
      continue;
    }
    const operator = operators.find((candidate) => source.startsWith(candidate.text, index));
    if (operator) {
      flush(redirectKinds.has(operator.kind));
      if (operator.kind === 'unreadable') return null;
      tokens.push({ type: 'operator', kind: operator.kind });
      index += operator.text.length;
      continue;
    }
    if (unreadableCharacters.has(character)) return null;
    append(character, false);
    index += 1;
  }
  flush(false);
  return tokens;
}

/**
 * @param {ShellToken[]} tokens
 * @returns {PlainCommand[] | null}
 */
function assembleCommands(tokens) {
  /** @type {PlainCommand[]} */
  const commands = [];
  let step = 0;
  /** @type {{ words: string[], writes: string[] }} */
  let current = { words: [], writes: [] };
  /** @type {OperatorKind | null} */
  let redirect = null;
  let operatorPending = false;
  /** @returns {'command' | 'empty' | null} */
  const finish = () => {
    if (redirect) return null;
    if (current.words.length === 0 && current.writes.length === 0) {
      return operatorPending ? null : 'empty';
    }
    commands.push({ step, ...current });
    current = { words: [], writes: [] };
    operatorPending = false;
    return 'command';
  };
  for (const token of tokens) {
    if (token.type === 'word') {
      const fileDescriptor = redirect === 'duplicate' && /^(?:\d+|-)$/u.test(token.value);
      if (redirect === 'write' || (redirect === 'duplicate' && !fileDescriptor)) {
        current.writes.push(token.value);
      } else if (redirect === null) {
        current.words.push(token.value);
      }
      redirect = null;
      continue;
    }
    if (redirectKinds.has(token.kind)) {
      if (redirect) return null;
      redirect = token.kind;
      continue;
    }
    const finished = finish();
    if (!finished || (token.kind !== 'sequence' && finished !== 'command')) return null;
    if (token.kind === 'pipe') operatorPending = true;
    else if (finished === 'command') step += 1;
    if (token.kind === 'and-or') operatorPending = true;
  }
  return finish() && commands.length > 0 ? commands : null;
}
