import { createHash } from 'node:crypto';
import hostSignalReceiptSchema from '../../../../../template/skills/krx-harness/assets/schemas/host-signal-receipt.schema.json' with {
  type: 'json',
};
import type { HandoffStorageOptions } from '../memory/handoff/handoff-store.js';
import { canonicalJsonString, sha256Text } from '../memory/storage/canonical-json.js';
import { assertMatchesSchema, compileJsonSchema } from '../schema/assert-json-schema.js';

/**
 * Host signal contract (WP6 T06-04, design §4.5). The receipt is the minimal
 * deterministic record: signal identity, payload identity, exact command,
 * Task/Handoff pointers and workspace identity. It never carries prompt text,
 * model output or secrets; the payload bytes stay in a bounded local file.
 */

const signalIdPattern = /^sig_[a-f0-9]{32}$/;

interface HostSignalPointers {
  task?: { id: string };
  handoff?: { sessionBase: string; handoffGeneration: number };
}

export interface HostSignalInput {
  /** Explicit stable identity; otherwise derived deterministically. */
  signalId?: string | undefined;
  event: string;
  /** Exact payload bytes as delivered by the host or payload file. */
  payloadText: string;
  /** Origin path when read from a file; stdin signals use the stored copy. */
  payloadPath?: string | undefined;
  commandExact: string;
  pointers?: HostSignalPointers | undefined;
  host?:
    | { session?: string | null | undefined; transcriptPath?: string | null | undefined }
    | undefined;
  cwd?: string | undefined;
  /** Optional model supplement; committed through the typed handoff writer. */
  supplement?: HandoffStorageOptions | undefined;
}

export interface HostSignalReceipt {
  schemaVersion: 1;
  signalId: string;
  event: string;
  receivedAt: string;
  payload: { path: string; digest: string };
  commandExact: string;
  pointers: {
    task: { id: string } | null;
    handoff: { sessionBase: string; handoffGeneration: number } | null;
  };
  workspace: { cwd: string; projectId: string | null; workspaceId: string | null };
  host: { session: string | null; transcriptPath: string | null };
}

export interface HostSignalCheckpoint {
  schemaVersion: 1;
  signalId: string;
  frozenAt: string;
  receiptPath: string;
  workspace: HostSignalReceipt['workspace'];
  task: {
    id: string;
    available: boolean;
    status?: string;
    nextAction?: string;
    reason?: string;
  } | null;
  handoff: {
    sessionBase: string;
    handoffGeneration: number;
    claimState: string | null;
    memoryId: string | null;
  } | null;
  /** Identity-only recovery pointers; never narrative bodies. */
  activeHandoffs: Array<{ memoryId: string; sessionBase: string; handoffGeneration: number }>;
}

export interface HostSignalCursor {
  schemaVersion: 1;
  lastSignalId: string;
  consumedAt: string;
  receiptPath: string;
  checkpointPath: string;
}

export interface HostSignalResult {
  version: 1;
  status: 'persisted' | 'unchanged' | 'new-payload-required' | 'checkpoint-not-persisted';
  signalId: string;
  action: 'created' | 'unchanged' | 'none';
  reasonCode:
    | 'signal-persisted'
    | 'duplicate-signal-state-proven'
    | 'signal-path-drift'
    | 'signal-command-drift'
    | 'signal-payload-drift'
    | 'checkpoint-not-persisted';
  receiptPath?: string;
  checkpointPath?: string;
  cursor?: { lastSignalId: string; consumedAt: string };
  persisted: { receipt: boolean; checkpoint: boolean; cursor: boolean };
  supplement: {
    state: 'skipped' | 'committed' | 'failed';
    reasonCode: string;
    path?: string;
  };
  guidance?: string;
}

const validateReceipt = compileJsonSchema(hostSignalReceiptSchema);

export function assertSignalId(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !signalIdPattern.test(value)) {
    throw new Error(`Invalid signalId: ${String(value)}`);
  }
}

export function validateHostSignalReceipt(value: unknown): HostSignalReceipt {
  assertMatchesSchema('Host signal receipt', validateReceipt, value);
  return value as HostSignalReceipt;
}

export function payloadDigest(payloadText: string): string {
  return sha256Text(payloadText);
}

/** Deterministic signal identity for hosts that do not supply one. */
export function derivedSignalId(input: {
  event: string;
  payloadDigest: string;
  hostSession?: string | null;
  turnId?: string | null;
  trigger?: string | null;
  reason?: string | null;
}): string {
  const digest = createHash('sha256')
    .update(
      canonicalJsonString({
        event: input.event,
        payloadDigest: input.payloadDigest,
        hostSession: input.hostSession ?? null,
        turnId: input.turnId ?? null,
        trigger: input.trigger ?? null,
        reason: input.reason ?? null,
      }),
    )
    .digest('hex');
  return `sig_${digest.slice(0, 32)}`;
}

function oneLine(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || /\r|\n/u.test(value)) {
    throw new Error(`Codex hook payload ${field} must be one non-empty line`);
  }
}

/**
 * Map the official Codex PreCompact/SessionEnd stdin JSON onto the signal
 * contract. Only the two verified managed events are accepted; anything else
 * fails closed instead of guessing a host transport.
 */
export function codexHookSignalInput(
  payload: unknown,
  payloadText: string,
  commandExact: string,
): HostSignalInput {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Codex hook payload must be a JSON object');
  }
  const record = payload as Record<string, unknown>;
  oneLine(record.hook_event_name, 'hook_event_name');
  if (!['PreCompact', 'SessionEnd'].includes(record.hook_event_name)) {
    throw new Error(`Unsupported managed Codex hook event: ${record.hook_event_name}`);
  }
  oneLine(record.session_id, 'session_id');
  oneLine(record.cwd, 'cwd');
  if (record.transcript_path !== null && typeof record.transcript_path !== 'string') {
    throw new Error('Codex hook payload transcript_path must be a string or null');
  }
  const event = record.hook_event_name;
  let turnId: string | null = null;
  let trigger: string | null = null;
  let reason: string | null = null;
  if (event === 'PreCompact') {
    oneLine(record.turn_id, 'turn_id');
    oneLine(record.trigger, 'trigger');
    if (!['manual', 'auto'].includes(record.trigger)) {
      throw new Error(`Invalid Codex PreCompact trigger: ${String(record.trigger)}`);
    }
    turnId = record.turn_id;
    trigger = record.trigger;
  } else {
    oneLine(record.reason, 'reason');
    reason = record.reason;
  }
  const digest = payloadDigest(payloadText);
  return {
    signalId: derivedSignalId({
      event,
      payloadDigest: digest,
      hostSession: record.session_id,
      turnId,
      trigger,
      reason,
    }),
    event,
    payloadText,
    commandExact,
    host: {
      session: record.session_id,
      transcriptPath: record.transcript_path,
    },
    cwd: record.cwd,
  };
}
