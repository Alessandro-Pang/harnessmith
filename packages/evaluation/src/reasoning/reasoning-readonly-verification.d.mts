/** Typed surface of the host-neutral provable read-only verification contract. */

/**
 * True when the whole command (single or compound) is provably read-only: every
 * segment is a non-mutating reader, a no-op, a read-only git subcommand, or an
 * inline-eval/heredoc script with a read capability and no mutation capability.
 * Never proves a write; only proves the command cannot mutate the artifact.
 */
export function isProvableReadOnlyVerification(command: unknown): boolean;

/**
 * True when any segment is an inline-eval or heredoc interpreter form (an extractable
 * script), regardless of read-only-ness. Distinguishes analyzable script mutations from
 * genuinely unanalyzable commands. Never proves a write or a read.
 */
export function hasInlineEvalScript(command: unknown): boolean;

/** Git options that can execute a pager, external diff, or textconv command. */
export function hasExecutableGitReadOption(tokens: string[]): boolean;
