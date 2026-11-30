import { existsSync } from 'node:fs';
import type { Runtime } from '../../types.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { freezeCheckpoint } from './host-signal-checkpoint.js';
import {
  type HostSignalCheckpoint,
  type HostSignalCursor,
  type HostSignalReceipt,
  type HostSignalResult,
  payloadDigest,
} from './host-signal-contract.js';
import {
  type DeterministicPaths,
  notPersistedResult,
  type PersistedFlags,
  persistedSignalResult,
  unchangedSignalResult,
} from './host-signal-results.js';
import {
  type HostSignalPaths,
  persistSignalCheckpoint,
  persistSignalCursor,
  persistSignalPayload,
  readHostSignalCheckpoint,
  readHostSignalCursor,
  signalCheckpointPath,
  signalPayloadPath,
} from './host-signal-store.js';

/**
 * Duplicate replay under the store lock: verify every persisted artifact
 * (stored payload, frozen checkpoint, consumption cursor) against the receipt
 * identity, recover only missing stages, and never overwrite drifted bytes.
 * `unchanged` is claimed only when all artifacts verified with zero writes.
 */

const maximumReplayPayloadBytes = 256 * 1024;

/**
 * Structural equality of every checkpoint field derived from the receipt at
 * freeze time: schema/signal identity, receipt path, the full workspace
 * binding (cwd/projectId/workspaceId) and the Task/Handoff pointer identities.
 * Freeze-time state (frozenAt, task availability/status, claim state,
 * activeHandoffs) is legitimately re-derivable and is not compared. A null
 * handoff is a documented degraded freeze; a present one must match the
 * pointer identity.
 */
function checkpointMatchesReceipt(
  checkpoint: HostSignalCheckpoint,
  receipt: HostSignalReceipt,
  receiptPath: string,
): boolean {
  if (
    checkpoint.schemaVersion !== 1 ||
    checkpoint.signalId !== receipt.signalId ||
    checkpoint.receiptPath !== receiptPath
  ) {
    return false;
  }
  const workspace = checkpoint.workspace;
  if (
    !workspace ||
    workspace.cwd !== receipt.workspace.cwd ||
    workspace.projectId !== receipt.workspace.projectId ||
    workspace.workspaceId !== receipt.workspace.workspaceId
  ) {
    return false;
  }
  const taskPointer = receipt.pointers.task;
  if (taskPointer) {
    if (!checkpoint.task || checkpoint.task.id !== taskPointer.id) return false;
  } else if (checkpoint.task !== null) {
    return false;
  }
  const handoffPointer = receipt.pointers.handoff;
  if (checkpoint.handoff) {
    if (
      !handoffPointer ||
      checkpoint.handoff.sessionBase !== handoffPointer.sessionBase ||
      checkpoint.handoff.handoffGeneration !== handoffPointer.handoffGeneration
    ) {
      return false;
    }
  }
  return true;
}

/** Cursor stage: verify, recover when missing, never regress a newer cursor. */
function verifyOrRecoverCursor(
  runtime: Runtime,
  scopeKey: string,
  paths: HostSignalPaths,
  receipt: HostSignalReceipt,
  deterministic: DeterministicPaths,
  persisted: PersistedFlags,
  drifted: (artifact: string) => HostSignalResult,
): { result: HostSignalResult | null; wrote: boolean } {
  const supplement: HostSignalResult['supplement'] = {
    state: 'skipped',
    reasonCode: 'replay-no-supplement',
  };
  let cursor: HostSignalCursor | null;
  try {
    cursor = readHostSignalCursor(runtime, scopeKey);
  } catch (error) {
    return {
      result: notPersistedResult(
        receipt.signalId,
        persisted,
        supplement,
        error,
        'Cursor is unreadable; the signal is not proven consumed.',
        deterministic,
      ),
      wrote: false,
    };
  }
  if (cursor === null) {
    persistSignalCursor(paths, {
      schemaVersion: 1,
      lastSignalId: receipt.signalId,
      consumedAt: new Date().toISOString(),
      receiptPath: deterministic.receiptPath,
      checkpointPath: deterministic.checkpointPath,
    });
    persisted.cursor = true;
    return { result: null, wrote: true };
  }
  if (cursor.lastSignalId === receipt.signalId) {
    if (
      cursor.receiptPath !== deterministic.receiptPath ||
      cursor.checkpointPath !== deterministic.checkpointPath
    ) {
      return { result: drifted('Cursor'), wrote: false };
    }
    persisted.cursor = true;
    return { result: null, wrote: false };
  }
  // A later signal legitimately advanced the cursor; never regress it, and
  // never claim this old signal's cursor write is re-proven.
  return {
    result: {
      ...unchangedSignalResult(receipt.signalId, deterministic.receiptPath),
      persisted: { receipt: true, checkpoint: true, cursor: false },
      guidance:
        'The consumption cursor has advanced past this signal; this replay does not re-prove its cursor write.',
    },
    wrote: false,
  };
}

export function recoverDuplicateSignal(
  runtime: Runtime,
  scopeInput: string,
  scopeKey: string,
  paths: HostSignalPaths,
  receipt: HostSignalReceipt,
  payloadText: string,
  receiptPath: string,
): HostSignalResult {
  const persisted: PersistedFlags = { receipt: true, checkpoint: false, cursor: false };
  const checkpointPath = signalCheckpointPath(paths, receipt.signalId);
  const deterministic: DeterministicPaths = { receiptPath, checkpointPath };
  const supplement: HostSignalResult['supplement'] = {
    state: 'skipped',
    reasonCode: 'replay-no-supplement',
  };
  const drifted = (artifact: string): HostSignalResult =>
    notPersistedResult(
      receipt.signalId,
      persisted,
      supplement,
      new Error(`${artifact} drifted from the receipt identity`),
      'Persisted signal artifacts drifted; refusing to claim unchanged or overwrite them.',
      deterministic,
    );
  let wrote = false;
  try {
    const payloadPath = signalPayloadPath(paths, receipt.signalId);
    if (!existsSync(payloadPath)) {
      persistSignalPayload(paths, receipt.signalId, payloadText);
      wrote = true;
    } else {
      const stored = readBoundedRegularFile(payloadPath, {
        maxBytes: maximumReplayPayloadBytes,
        subject: 'Host signal payload',
      });
      if (payloadDigest(stored.content) !== receipt.payload.digest)
        return drifted('Stored payload');
    }
    if (!existsSync(checkpointPath)) {
      const checkpoint = freezeCheckpoint(
        runtime,
        scopeInput,
        receipt,
        receiptPath,
        new Date().toISOString(),
      );
      persistSignalCheckpoint(paths, checkpoint);
      wrote = true;
    } else {
      let checkpoint: HostSignalCheckpoint | null;
      try {
        checkpoint = readHostSignalCheckpoint(runtime, scopeKey, receipt.signalId);
      } catch {
        return drifted('Checkpoint');
      }
      if (!checkpoint || !checkpointMatchesReceipt(checkpoint, receipt, receiptPath)) {
        return drifted('Checkpoint');
      }
    }
    persisted.checkpoint = true;
    const cursorStage = verifyOrRecoverCursor(
      runtime,
      scopeKey,
      paths,
      receipt,
      deterministic,
      persisted,
      drifted,
    );
    if (cursorStage.result) return cursorStage.result;
    wrote = wrote || cursorStage.wrote;
    return wrote
      ? persistedSignalResult(receipt.signalId, deterministic, persisted, supplement)
      : unchangedSignalResult(receipt.signalId, receiptPath);
  } catch (error) {
    return notPersistedResult(
      receipt.signalId,
      persisted,
      supplement,
      error,
      'Replay recovery failed; the signal is not proven fully persisted.',
      deterministic,
    );
  }
}
