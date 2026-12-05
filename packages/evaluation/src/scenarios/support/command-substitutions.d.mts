/** Extract executable command-substitution payloads, excluding single-quoted literals. */
export function commandSubstitutionPayloads(command: unknown): string[];
