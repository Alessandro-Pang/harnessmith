export interface ParsedHarnessReasoningCommand {
  subcommand: 'route' | 'bootstrap';
  args: string[];
  tokens: string[];
  /** True when `--project` carried the exact `$(pwd)` form (needs cwd proof). */
  projectIsPwd: boolean;
}

/** Strict single-command parse of a bare candidate `krx`/`kyrbis` route/bootstrap invocation. */
export function parseHarnessReasoningCommand(
  command: unknown,
): ParsedHarnessReasoningCommand | null;

/**
 * True only for a strict bare non-programmable reader (`cat`, `head`, `tail`) whose sole
 * file argument is exactly the canonical document path; head/tail also accept one
 * `-n <positive count>` flag. Interpreters, extra arguments, and other shapes fail closed.
 */
export function isCanonicalSectionRead(command: unknown, canonicalPath: string): boolean;

/** The sole file argument of a strict non-programmable reader command, or null. */
export function sectionReaderPath(command: unknown): string | null;

/** The sole file argument of a strict targeted bounded section grep, or null. */
export function sectionGrepReaderPath(command: unknown): string | null;

/** True only for a successful full-file native `read` of the exact canonical document path. */

/** The first section-read position judging shell and native reads against accepted canonical paths. */
export function canonicalSectionReadIndex(
  trace: ReadonlyArray<{
    command: string;
    output: string;
    exitCode: number | null;
    native?: unknown;
  }>,
  sectionEvidence: { heading: string; marker: string } | undefined,
  canonicalPaths: readonly string[],
): number;

/** True only for a strict inline-eval write call targeting the reasoning result artifact. */
export function isReasoningResultWrite(command: unknown): boolean;
