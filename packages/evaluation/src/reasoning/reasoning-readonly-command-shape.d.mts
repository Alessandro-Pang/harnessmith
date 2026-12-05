/** Typed surface of the command-shape parsing helpers (shape only, no judgment). */

/**
 * Quote-aware split of a compound command on `;`, `&&`, `||`, `|`. A heredoc is
 * kept intact, and the newline ending its terminator line starts a new segment.
 * Null on an unterminated quote.
 */
export function splitSegments(command: string): string[] | null;

/** Loose quote-aware whitespace tokenization of one compound segment. */
export function looseTokens(segment: string): string[] | null;

/**
 * Remove safe redirects outside quotes; null when an output redirect to a real
 * file remains (that mutates). Quoted script bodies are preserved verbatim.
 */
export function stripSafeRedirects(segment: string): string | null;