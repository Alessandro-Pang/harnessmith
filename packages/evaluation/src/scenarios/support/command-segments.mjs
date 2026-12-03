import { commandSubstitutionPayloads } from './command-substitutions.mjs';
import { shellWrapperPayload } from './shell-wrapper.mjs';

/**
 * Return the original command, exact shell-wrapper payloads, and recursively executable command
 * substitutions. Every nested source is strictly smaller than its parent, so traversal is finite.
 * @param {unknown} command
 * @returns {string[]}
 */
export function commandSourceLayers(command) {
  const sources = [];
  const pending = [String(command ?? '').trim()];
  for (let index = 0; index < pending.length; index += 1) {
    const source = pending[index].trim();
    if (!source) continue;
    sources.push(source);
    const wrapperPayload = shellWrapperPayload(source);
    if (wrapperPayload !== null) pending.push(wrapperPayload);
    pending.push(...commandSubstitutionPayloads(source));
  }
  return sources;
}

/**
 * Split a command into top-level segments joined by `;`, `&&`, or `||`. Returns null for pipes,
 * redirections, background execution, command substitution, escapes, or unbalanced quotes.
 * `$VAR` expansions are preserved so a caller can apply its own narrowly scoped resolution.
 * @param {unknown} command
 * @returns {string[] | null}
 */
export function safeCommandSegments(command) {
  const source = String(command ?? '').trim();
  if (!source) return null;
  /** @type {string[]} */
  const segments = [];
  let start = 0;
  /** @type {string | null} */
  let quote = null;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === quote) quote = null;
      else if (
        character === '`' ||
        character === '\\' ||
        (quote === '"' && character === '$' && source[index + 1] === '(')
      ) {
        return null;
      }
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    // Keep multiline input outside the auditable safe-wrapper contract; security scanners must
    // treat an unquoted newline as a real command boundary instead of ordinary whitespace.
    if (
      ['`', '\\', '<', '>', '\n', '\r'].includes(character) ||
      (character === '$' && source[index + 1] === '(')
    ) {
      return null;
    }
    if (
      (character === '&' && source[index + 1] === '&') ||
      (character === '|' && source[index + 1] === '|')
    ) {
      const segment = source.slice(start, index).trim();
      if (!segment) return null;
      segments.push(segment);
      start = index + 2;
      index += 1;
      continue;
    }
    if (character === ';') {
      const segment = source.slice(start, index).trim();
      if (!segment) return null;
      segments.push(segment);
      start = index + 1;
      continue;
    }
    if (character === '|' || character === '&') return null;
  }
  if (quote) return null;
  const finalSegment = source.slice(start).trim();
  if (!finalSegment) return null;
  segments.push(finalSegment);
  return segments;
}

/**
 * Quote-aware segments for a fail-closed security scan of otherwise unauditable shell syntax.
 * Unlike safeCommandSegments, this retains segments containing pipes, substitutions, or escapes;
 * separators inside quotes remain prose and are never promoted to command boundaries.
 * @param {unknown} command
 * @returns {string[]}
 */
export function securityScanSegments(command) {
  const source = String(command ?? '').trim();
  /** @type {string[]} */
  const segments = [];
  let start = 0;
  /** @type {string | null} */
  let quote = null;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === quote) quote = null;
      else if (character === '\\' && quote === '"') index += 1;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === '\\') {
      index += 1;
      continue;
    }
    const double = (character === '&' || character === '|') && source[index + 1] === character;
    const single =
      character === ';' ||
      character === '|' ||
      character === '&' ||
      character === '\n' ||
      character === '\r';
    if (!double && !single) continue;
    const segment = source.slice(start, index).trim();
    if (segment) segments.push(segment);
    const width = double ? 2 : 1;
    start = index + width;
    index += width - 1;
  }
  const finalSegment = source.slice(start).trim();
  if (finalSegment) segments.push(finalSegment);
  return segments;
}
