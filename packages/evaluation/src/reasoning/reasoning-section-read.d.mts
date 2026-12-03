/** Typed surface of the host-neutral reasoning section-read contract. */

/** The sole file argument of a strict non-programmable reader command, or null. */
export function sectionReaderPath(command: unknown): string | null;

/**
 * True only for a strict bare non-programmable reader (`cat`, `head`, `tail`) whose sole
 * file argument is exactly the canonical document path; head/tail also accept one
 * `-n <positive count>` flag. Interpreters, extra arguments, and other shapes fail closed.
 */
export function isCanonicalSectionRead(command: unknown, canonicalPath: string): boolean;

/** The sole file argument of a strict targeted bounded section grep, or null. */
export function sectionGrepReaderPath(command: unknown): string | null;

/**
 * True only for a targeted grep of the exact canonical path whose pattern is the
 * fixed section heading and whose `-A` window is finite and bounded.
 */
export function isCanonicalSectionGrep(
  command: unknown,
  canonicalPath: string,
  heading: string,
): boolean;

/**
 * True only for a successful full-file native `read` of the exact canonical document
 * path (no explicit offset/limit window). Partial reads and failed outcomes fail closed.
 */

/**
 * The first section-read position judging shell and native reads against the accepted
 * canonical paths with the same strict contracts; -1 when none matches.
 */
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
