import type { Runtime } from '../../types.js';
import type { HostSignalResult } from './host-signal-contract.js';
import type { ReplayClassifier } from './host-signal-input.js';
import { readHostSignalReceipt } from './host-signal-store.js';

/** Honest result shapes: unchanged replay, drift, partial persistence, success. */

export type PersistedFlags = HostSignalResult['persisted'];

export interface DeterministicPaths {
  receiptPath: string;
  checkpointPath: string;
}

export function unchangedSignalResult(signalId: string, receiptPath: string): HostSignalResult {
  return {
    version: 1,
    status: 'unchanged',
    signalId,
    action: 'unchanged',
    reasonCode: 'duplicate-signal-state-proven',
    receiptPath,
    persisted: { receipt: true, checkpoint: true, cursor: true },
    supplement: { state: 'skipped', reasonCode: 'replay-no-supplement' },
  };
}

export function persistedSignalResult(
  signalId: string,
  deterministic: DeterministicPaths,
  persisted: PersistedFlags,
  supplement: HostSignalResult['supplement'],
): HostSignalResult {
  return {
    version: 1,
    status: 'persisted',
    signalId,
    action: 'created',
    reasonCode: 'signal-persisted',
    receiptPath: deterministic.receiptPath,
    checkpointPath: deterministic.checkpointPath,
    cursor: { lastSignalId: signalId, consumedAt: new Date().toISOString() },
    persisted,
    supplement,
  };
}

export function notPersistedResult(
  signalId: string,
  persisted: PersistedFlags,
  supplement: HostSignalResult['supplement'],
  error: unknown,
  guidance: string,
  paths?: DeterministicPaths,
): HostSignalResult {
  return {
    version: 1,
    status: 'checkpoint-not-persisted',
    signalId,
    action: 'none',
    reasonCode: 'checkpoint-not-persisted',
    ...(paths === undefined
      ? {}
      : { receiptPath: paths.receiptPath, checkpointPath: paths.checkpointPath }),
    persisted,
    supplement,
    guidance: `${guidance} ${String(error instanceof Error ? error.message : error)}`,
  };
}

/** Replay classification happens before any write: drift gets zero mutation. */
export function replayShortCircuit(
  runtime: Runtime,
  scopeKey: string,
  signalId: string,
  receiptPath: string,
  classify: ReplayClassifier,
): HostSignalResult | null {
  const first = classify(readHostSignalReceipt(runtime, scopeKey, signalId));
  if (first.decision === 'execute') return null;
  if (first.decision === 'skip-duplicate') return unchangedSignalResult(signalId, receiptPath);
  return {
    version: 1,
    status: 'new-payload-required',
    signalId,
    action: 'none',
    reasonCode: first.checks.pathIdentity
      ? first.checks.commandIdentity
        ? 'signal-payload-drift'
        : 'signal-command-drift'
      : 'signal-path-drift',
    persisted: { receipt: false, checkpoint: false, cursor: false },
    supplement: { state: 'skipped', reasonCode: 'replay-no-supplement' },
    guidance:
      'The same signal ID cannot mutate with a changed path, command or digest; present a new payload identity.',
  };
}
