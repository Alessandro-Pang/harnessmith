/** Typed surface of the structural reasoning result-write form contract. */

/**
 * True only for a strict inline-eval script whose recognizable write call targets the
 * exact reasoning result artifact path as a quoted first argument. Arbitrary token
 * inclusion, dummy printers, and unverifiable script forms never count.
 */
export function isReasoningResultWrite(command: unknown): boolean;

/**
 * True when a command targets the artifact path but is neither a recognized write nor
 * a provable read: dummy writers and unrecognized artifact mutations fail closed.
 * Absolute-path interpreter/shell heads are analyzed by basename exactly like bare
 * heads, because they bypass the fixture PATH wrappers and can never be observed.
 */
export function isUnrecognizedResultMutation(command: unknown): boolean;

/** The exact reasoning result artifact path (fixture-relative). */
export const resultArtifactPath: string;

/** True when a token is the exact artifact path or an absolute path ending in it. */
export function isArtifactPathToken(token: string): boolean;

/** Inline-eval flags per interpreter head. */
export const evalFlags: Record<string, string[]>;

/** The script of a strict three-token inline-eval invocation, or null. */
export function strictEvalScript(tokens: string[]): string | null;

/**
 * True for a normalized native write/edit/patch tool action targeting the exact
 * artifact path with a successful host-reported outcome. The side effect is
 * proven by the parent attestation, never by this descriptor.
 */
export function isReasoningNativeResultWrite(native: unknown): boolean;

/**
 * True for a Codex apply_patch heredoc or plain patch invocation targeting the
 * exact artifact path (Add/Update, never Delete-only). A tool-write candidate.
 */
export function isReasoningToolPatchWrite(command: unknown): boolean;
