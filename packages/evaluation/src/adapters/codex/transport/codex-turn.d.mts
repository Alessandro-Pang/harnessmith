/** Typed surface of the Codex turn builder consumed by adapter-side TypeScript. */

export declare function buildCodexTurn(options: {
  threadId?: string | null;
  model: string;
  repo: string;
  writable: boolean;
  additionalDirs?: string[];
  configOverrides?: string[];
  ephemeral?: boolean;
}): string[];

export declare function parseCodexInputTokens(stdout: string): number;

export declare function parseCodexThreadId(stdout: string): string;
