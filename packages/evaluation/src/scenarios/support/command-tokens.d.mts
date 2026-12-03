/** Typed surface of the shared strict command tokenizer and single-JSON parser. */

/** One whole JSON object (never JSONL lines or debug noise), or null. */
export function parseSingleJsonObject(value: unknown): Record<string, unknown> | null;

/**
 * Strict single-command shell tokenization: quotes honored, conjunctions,
 * pipes, redirects, expansion, comments, and multi-line scripts rejected.
 */
export function tokenizeSingleCommand(command: unknown): string[] | null;

/** Tokenize with the fixed `/bin/{bash,zsh} -lc` unwrap (max depth 4). */
export function exactCommandTokens(command: unknown): string[] | null;