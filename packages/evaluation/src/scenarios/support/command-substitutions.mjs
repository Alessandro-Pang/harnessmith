/** @param {string} source @param {number} start */
function closingBacktick(source, start) {
  for (let index = start; index < source.length; index += 1) {
    if (source[index] === '\\') index += 1;
    else if (source[index] === '`') return index;
  }
  return -1;
}

/** @param {string} source @param {number} openingParen */
function closingParen(source, openingParen) {
  let depth = 1;
  /** @type {string | null} */
  let quote = null;
  for (let index = openingParen + 1; index < source.length; index += 1) {
    const character = source[index];
    if (quote === "'") {
      if (character === "'") quote = null;
      continue;
    }
    if (character === '\\') {
      index += 1;
      continue;
    }
    if (character === "'" && quote === null) {
      quote = "'";
      continue;
    }
    if (character === '"') {
      if (quote === null) quote = '"';
      else if (quote === '"') quote = null;
      continue;
    }
    if (character === '`') {
      const closing = closingBacktick(source, index + 1);
      if (closing < 0) return -1;
      index = closing;
      continue;
    }
    if (character === '$' && source[index + 1] === '(') {
      // A nested substitution is parsed in its own quote context, including when it appears
      // inside double quotes. Its closing parenthesis must not be mistaken for a quoted literal.
      const closing = closingParen(source, index + 1);
      if (closing < 0) return -1;
      index = closing;
      continue;
    }
    if (quote === null && character === '(') depth += 1;
    else if (quote === null && character === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/**
 * Extract command-substitution payloads that the shell can execute. Single-quoted substitutions
 * remain literal; substitutions inside double quotes and unquoted text are included. Nested
 * payloads are discovered when the caller recursively scans each returned payload.
 * @param {unknown} command
 * @returns {string[]}
 */
export function commandSubstitutionPayloads(command) {
  const source = String(command ?? '');
  /** @type {string[]} */
  const payloads = [];
  /** @type {string | null} */
  let quote = null;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quote === "'") {
      if (character === "'") quote = null;
      continue;
    }
    if (character === '\\') {
      index += 1;
      continue;
    }
    if (character === "'" && quote === null) {
      quote = "'";
      continue;
    }
    if (character === '"') {
      if (quote === null) quote = '"';
      else if (quote === '"') quote = null;
      continue;
    }
    if (character === '`') {
      const closing = closingBacktick(source, index + 1);
      if (closing < 0) break;
      payloads.push(source.slice(index + 1, closing));
      index = closing;
      continue;
    }
    if (character === '$' && source[index + 1] === '(') {
      const closing = closingParen(source, index + 1);
      if (closing < 0) break;
      payloads.push(source.slice(index + 2, closing));
      index = closing;
    }
  }
  return payloads;
}
