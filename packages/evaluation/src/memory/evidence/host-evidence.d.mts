import type { MemoryAction } from '../catalog/memory-catalog.js';

/** One normalized command observation from a host turn. */
export interface HostCommandEvidence {
  command: string;
  output: string;
  turnCompleted: boolean;
  toolCompleted: boolean;
  /** Process exit code when the host reports one; null when unavailable. */
  exitCode: number | null;
}

export interface ParsedHarnessMemoryCommand {
  subcommand: string;
  args: string[];
  tokens: string[];
}

export interface TypedWriterOutput {
  action: MemoryAction;
  reasonCode: string;
}

export interface StatusReportVerification {
  passed: boolean;
  reasons: string[];
}

/** Strict single-command parse of a candidate `krx`/`kyrbis` memory invocation. */
export function parseHarnessMemoryCommand(command: unknown): ParsedHarnessMemoryCommand | null;

/** Last typed Memory writer result from completed real candidate CLI commands. */
export function extractTypedWriterOutput(
  commands: readonly HostCommandEvidence[],
): TypedWriterOutput | undefined;

/** Independent oracle for the catalog `status` operation's project status report. */
export function verifyStatusReportEvidence(
  commands: readonly HostCommandEvidence[],
): StatusReportVerification;