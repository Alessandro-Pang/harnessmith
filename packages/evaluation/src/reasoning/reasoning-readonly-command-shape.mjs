/**
 * Command-shape parsing helpers for the provable read-only verification contract:
 * quote-aware compound segmentation, loose tokenization, and safe-redirect
 * stripping. These only describe shape; the read-only judgment lives in
 * `reasoning-readonly-verification.mjs`. Shared verbatim by every Host observer
 * and the independent scorer.
 */

/**
 * Quote-aware split of a compound command on `;`, `&&`, `||`, `|`. A heredoc
 * (`<<[-] ['"]DELIM['"] … DELIM`) is kept intact: its body is opaque script text,
 * so `;`/`|` inside it never split the compound (the interpreter reads the whole
 * body). Returns null on an unterminated quote.
 * @param {string} command
 * @returns {string[] | null}
 */
export function splitSegments(command) {
  const segments = [];
  let current = '';
  let quote = null;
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
    if (two === '<<') {
      const heredoc = consumeHeredoc(command, index);
      if (heredoc) {
        current += heredoc.text;
        index = heredoc.end - 1;
        // The newline that ends the terminator line closes the heredoc command;
        // the following line starts a new segment (`… PY\ngit status`). A
        // terminator at EOF has no trailing newline and stays a single segment.
        if (command[heredoc.end] === '\n') {
          segments.push(current);
          current = '';
          index = heredoc.end;
        }
        continue;
      }
    }
    if (character === ';' || character === '|' || two === '&&' || two === '||') {
      segments.push(current);
      current = '';
      if (two === '&&' || two === '||') index += 1;
      continue;
    }
    current += character;
  }
  if (quote) return null;
  segments.push(current);
  return segments.map((segment) => segment.trim()).filter(Boolean);
}

/**
 * Consume a heredoc starting at `start` (`command[start..]` begins `<<`). Returns
 * the verbatim heredoc text (operator + delimiter + body + closing line) and the
 * index just past it, or null when no well-formed heredoc delimiter is present.
 * @param {string} command
 * @param {number} start
 * @returns {{ text: string, end: number } | null}
 */
function consumeHeredoc(command, start) {
  let cursor = start + 2;
  if (command[cursor] === '-') cursor += 1;
  while (cursor < command.length && /[ \t]/u.test(command[cursor])) cursor += 1;
  const quote = command[cursor] === '"' || command[cursor] === "'" ? command[cursor] : null;
  if (quote) cursor += 1;
  const delimStart = cursor;
  while (cursor < command.length && /[A-Za-z0-9_]/u.test(command[cursor])) cursor += 1;
  const delimiter = command.slice(delimStart, cursor);
  if (!delimiter || !/[A-Za-z_]/u.test(delimiter[0])) return null;
  if (quote) {
    if (command[cursor] !== quote) return null;
    cursor += 1;
  }
  // The body runs to a line whose content is exactly the closing delimiter.
  const lines = command.slice(cursor).split('\n');
  let consumed = cursor;
  for (let line = 0; line < lines.length; line += 1) {
    const text = lines[line];
    consumed += text.length + 1;
    if (text.trim() === delimiter) {
      return { text: command.slice(start, consumed - 1), end: consumed - 1 };
    }
  }
  return null;
}

/**
 * Loose quote-aware whitespace tokenization (compound segments).
 * @param {string} segment
 * @returns {string[] | null}
 */
export function looseTokens(segment) {
  const tokens = [];
  let current = '';
  let quote = null;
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
  if (quote) return null;
  if (started) tokens.push(current);
  return tokens;
}

/**
 * The target token of a redirect starting at `cursor` (quote-aware).
 * @param {string} segment
 * @param {number} cursor
 * @returns {{ value: string, end: number }}
 */
function redirectTarget(segment, cursor) {
  let value = '';
  let quote = null;
  let end = cursor;
  while (end < segment.length) {
    const character = segment[end];
    if (quote) {
      if (character === quote) {
        end += 1;
        break;
      }
      value += character;
      end += 1;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      end += 1;
      continue;
    }
    if (/\s/u.test(character) || ';&|<>'.includes(character)) break;
    value += character;
    end += 1;
  }
  return { value, end };
}

/**
 * Parse one redirect whose operator starts at `start` (`segment[start]` is `>` or
 * `<`). Returns the index just past it and whether it is read-only-safe: fd
 * duplication (`2>&1`), output to /dev/null, and input (`< file`) are safe; an
 * output redirect to a real file is not.
 * @param {string} segment
 * @param {number} start
 * @returns {{ end: number, safe: boolean } | null}
 */
function parseRedirect(segment, start) {
  let cursor = start;
  while (cursor < segment.length && /[0-9]/u.test(segment[cursor])) cursor += 1;
  const operator = segment.slice(cursor, cursor + 2);
  if (operator === '>&' || operator === '<&') {
    let target = cursor + 2;
    while (target < segment.length && /[0-9]/u.test(segment[target])) target += 1;
    return { end: target, safe: target > cursor + 2 };
  }
  const isOutput = segment[start] === '>';
  cursor += operator === '>>' ? 2 : 1;
  while (cursor < segment.length && /\s/u.test(segment[cursor])) cursor += 1;
  const target = redirectTarget(segment, cursor);
  if (isOutput) return { end: target.end, safe: target.value === '/dev/null' };
  return { end: target.end, safe: target.value !== '' };
}

/**
 * Remove safe redirects outside quotes; return null when an output redirect to a
 * real file remains (that mutates). Quoted script bodies are preserved verbatim.
 * @param {string} segment
 * @returns {string | null}
 */
export function stripSafeRedirects(segment) {
  let result = '';
  let quote = null;
  for (let index = 0; index < segment.length; index += 1) {
    const character = segment[index];
    if (quote) {
      result += character;
      if (character === quote) quote = null;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      result += character;
      continue;
    }
    if (character === '>' || character === '<') {
      // An immediately adjacent fd-number prefix (`2>&1`, `3>file`) is part of the
      // redirect operator, not a standalone argument; drop it from the result.
      result = result.replace(/[0-9]+$/u, '');
      const redirect = parseRedirect(segment, index);
      if (!redirect?.safe) return null;
      index = redirect.end - 1;
      result += ' ';
      continue;
    }
    result += character;
  }
  return quote ? null : result;
}
