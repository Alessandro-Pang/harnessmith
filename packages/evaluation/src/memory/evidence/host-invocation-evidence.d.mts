import type { HostCommandEvidence } from './host-evidence.mjs';

/** Per-stream capture cap; matches the maximum scenario output cap. */
export const INVOCATION_STREAM_CAP: number;
/** Total journal byte budget; beyond it the ledger fails closed. */
export const INVOCATION_JOURNAL_MAX_BYTES: number;

/** Strict shape validation of one persisted ledger record (1-based contiguous seq). */
export function isLedgerRecord(value: unknown, index: number): boolean;

/** Pure validation + conversion of the persisted envelope into command evidence. */
export function deriveLedgerCommandEvidence(
  envelope: unknown,
): { commands: HostCommandEvidence[] } | { failure: string };