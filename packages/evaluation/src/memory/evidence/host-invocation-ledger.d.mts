/** One real candidate process invocation recorded by the fixture shim. */
export interface HarnessInvocationRecord {
  seq: number;
  name: 'krx' | 'kyrbis';
  argv: string[];
  cwd: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  /** Evaluator turn token recorded at invocation time; null when the env carried none. */
  turnId: string | null;
}

/** Persisted ledger envelope (records null when collection failed closed). */
export interface HarnessInvocationEnvelope {
  version: 1;
  records: HarnessInvocationRecord[] | null;
  shims: Array<{ name: string; expectedSha256: string | null; observedSha256: string | null }>;
  journal: {
    expectedInode: number;
    expectedDev: number;
    observedInode: number | null;
    observedDev: number | null;
    observedNlink: number | null;
    observedMode: number | null;
    observedSize: number | null;
  };
  turnRanges?: Array<{
    turn: number;
    start: number;
    end: number;
    completed: boolean;
    turnId: string;
  }>;
}

export { deriveLedgerCommandEvidence } from './host-invocation-evidence.mjs';

/** Evaluator-controlled per-turn attribution variable injected into the host env. */
export const INVOCATION_TURN_ENV: string;

/** Parent-owned ledger channel created during fixture initialization. */
export interface HarnessInvocationChannel {
  ledgerDir: string;
  journalPath: string;
  shimDir: string;
  /** sha256 of each installed wrapper shim's exact bytes at install time. */
  expectedShims: Array<{ name: string; sha256: string }>;
  /** Journal identity at creation; replacement/symlink attacks change it. */
  expectedJournal: { inode: number; dev: number };
}

/** Install ledger wrappers over the fixture's bare krx/kyrbis shims. */
export function installHarnessInvocationLedger(input: {
  root: string;
  shimDir: string;
  packageRoot: string;
  nodeBin: string;
}): HarnessInvocationChannel;

/** Current journal record count; null when unreadable (fail closed). */
export function readInvocationJournalCount(journalPath: string): number | null;

/** Collect the post-turn attested envelope; any tampering yields records: null. */
export function collectHarnessInvocations(
  channel: HarnessInvocationChannel,
): HarnessInvocationEnvelope;