/** @param {string[]} tokens */
function exactWrapperPayload(tokens) {
  if (
    tokens.length !== 3 ||
    !['/bin/zsh', '/bin/bash'].includes(tokens[0]) ||
    tokens[1] !== '-lc' ||
    !tokens[2]
  ) {
    return null;
  }
  return tokens[2];
}

/**
 * @param {string} source
 * @param {number} start
 * @param {string} quote
 */
function quotedOuterArgument(source, start, quote) {
  let value = '';
  for (let index = start + 1; index < source.length; index += 1) {
    const character = source[index];
    if (character === quote) return { value, end: index };
    if (character === '\\' && quote === '"') {
      const next = source[index + 1];
      if (next !== undefined && ['$', '`', '"', '\\', '\n'].includes(next)) {
        value += next === '\n' ? '' : next;
        index += 1;
        continue;
      }
    }
    value += character;
  }
  return null;
}

/**
 * Parse only the outer `/bin/zsh -lc <payload>` or `/bin/bash -lc <payload>` argv. The payload is
 * inner shell source, so single quotes may legally contain backticks, backslashes, and dollar
 * signs that the strict single-command tokenizer intentionally rejects. No payload is executed.
 * @param {unknown} command
 * @returns {string | null}
 */
export function shellWrapperPayload(command) {
  const source = String(command ?? '').trim();
  if (!source || source.includes('\0')) return null;
  /** @type {string[]} */
  const tokens = [];
  let token = '';
  let tokenStarted = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '"' || character === "'") {
      const quoted = quotedOuterArgument(source, index, character);
      if (quoted === null) return null;
      token += quoted.value;
      index = quoted.end;
      tokenStarted = true;
      continue;
    }
    if (/\s/u.test(character)) {
      if (tokenStarted) {
        tokens.push(token);
        token = '';
        tokenStarted = false;
      }
      continue;
    }
    if (character === '\\') {
      const next = source[index + 1];
      if (next === undefined) return null;
      token += next === '\n' ? '' : next;
      index += 1;
      tokenStarted = true;
      continue;
    }
    if (';&|<>`$'.includes(character)) return null;
    token += character;
    tokenStarted = true;
  }
  if (tokenStarted) tokens.push(token);
  return exactWrapperPayload(tokens);
}
