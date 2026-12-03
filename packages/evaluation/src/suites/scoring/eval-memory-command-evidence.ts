/**
 * Persisted command-evidence readers for the independent Memory scorer. The text
 * artifact (commands.json) is required for operational scenarios; the fixture
 * ledger artifact (invocations.json), when present, is authoritative and must
 * re-derive cleanly from its saved bytes (any violation throws, fail closed).
 */
import type { HostCommandEvidence } from '../../memory/evidence/host-evidence.mjs';
import { deriveLedgerCommandEvidence } from '../../memory/evidence/host-invocation-ledger.mjs';

type JsonRecord = Record<string, unknown>;
type ArtifactReader = (path: string) => Buffer;

function object(value: unknown, label: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as JsonRecord;
}

/** Strict shape validation of the persisted host-neutral command evidence. */
function commandEvidenceList(value: unknown): HostCommandEvidence[] {
  if (!Array.isArray(value)) throw new Error('Memory commands artifact must be an array');
  return value.map((item: unknown, index: number) => {
    const entry = object(item, `commands[${index}]`);
    if (
      typeof entry.command !== 'string' ||
      typeof entry.output !== 'string' ||
      typeof entry.turnCompleted !== 'boolean' ||
      typeof entry.toolCompleted !== 'boolean' ||
      !(entry.exitCode === null || typeof entry.exitCode === 'number') ||
      !(
        entry.turn === undefined ||
        (typeof entry.turn === 'number' && Number.isSafeInteger(entry.turn) && entry.turn >= 0)
      )
    ) {
      throw new Error(`Memory commands artifact has a malformed entry at index ${index}`);
    }
    return {
      command: entry.command,
      output: entry.output,
      turnCompleted: entry.turnCompleted,
      toolCompleted: entry.toolCompleted,
      exitCode: entry.exitCode as number | null,
      ...(entry.turn !== undefined ? { turn: entry.turn as number } : {}),
    };
  });
}

/** Read persisted command evidence. An operational scenario must carry the artifact
 *  (missing fails closed); a non-operational scenario may legitimately have none. A
 *  malformed artifact always throws. */
export function readCommandEvidence(
  readArtifact: ArtifactReader,
  required: boolean,
): HostCommandEvidence[] {
  let bytes: Buffer;
  try {
    bytes = readArtifact('commands.json');
  } catch {
    if (required) throw new Error('missing artifact commands.json');
    return [];
  }
  return commandEvidenceList(JSON.parse(bytes.toString('utf8')));
}

/**
 * Re-derive the authoritative ledger commands from the persisted invocations.json.
 * An absent artifact keeps the strict text evidence path (never widened); a present
 * artifact must validate and derive cleanly, otherwise the scorer fails closed.
 */
export function readLedgerCommandEvidence(
  readArtifact: ArtifactReader,
  textCommands: HostCommandEvidence[],
): HostCommandEvidence[] {
  let bytes: Buffer;
  try {
    bytes = readArtifact('invocations.json');
  } catch {
    return textCommands;
  }
  const envelope = object(JSON.parse(bytes.toString('utf8')), 'Memory invocations artifact');
  const derived = deriveLedgerCommandEvidence(envelope);
  if ('failure' in derived) {
    throw new Error(`Memory invocation ledger failed closed: ${derived.failure}`);
  }
  return derived.commands;
}
