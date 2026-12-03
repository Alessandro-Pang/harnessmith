/** Typed surface of the Codex reasoning strict route/bootstrap contract for adapter TypeScript. */

export interface ParsedCodexReasoningCommand {
  subcommand: 'route' | 'bootstrap';
  args: string[];
  tokens: string[];
  /** True when `--project` carried the exact `$(pwd)` form (needs cwd proof). */
  projectIsPwd: boolean;
}

export declare function parseCodexReasoningCommand(
  command: unknown,
): ParsedCodexReasoningCommand | null;
