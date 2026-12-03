export declare function forwardedProviderSecrets(
  overrides?: NodeJS.ProcessEnv,
  ambient?: NodeJS.ProcessEnv,
): string[];

export declare function redactForwardedSecrets(text: string, secrets: readonly string[]): string;

/** Structurally the shared `ArtifactState` shape (scenarios/support/types.mjs). */
export interface OpenCodeArtifactState {
  content: string;
  truncated: boolean;
  sanitizedBytes: number;
  fullSanitizedSha256?: string;
  omittedBytes?: number;
}

export declare function sanitizeAndBoundOpenCodeArtifact(
  input: unknown,
  maxBytes: number,
  overrides?: NodeJS.ProcessEnv,
  ambient?: NodeJS.ProcessEnv,
): OpenCodeArtifactState;