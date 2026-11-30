import type { Runtime } from '../../types.js';
import type { SignalReplayReport } from '../replay/signal-replay.js';
import type { HostSignalResult } from './host-signal-contract.js';
import type { ReplayClassifier } from './host-signal-input.js';
import { readHostSignalReceipt } from './host-signal-store.js';

/** Honest result shapes: unchanged replay, drift, partial persistence, success. */

export type PersistedFlags = HostSignalResult['persisted'];

export interface DeterministicPaths {
  receiptPath: string;
  checkpointPath: string;
}

/**
 * Only callers that verified every persisted artifact under the store lock may
 * use this shape; a receipt alone never proves checkpoint/cursor persistence.
 */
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

/** Drift gets zero mutation; the same signal ID cannot mutate with a new identity. */
export function signalDriftResult(
  signalId: string,
  checks: SignalReplayReport['checks'],
): HostSignalResult {
  return {
    version: 1,
    status: 'new-payload-required',
    signalId,
    action: 'none',
    reasonCode: checks.pathIdentity
      ? checks.commandIdentity
        ? 'signal-payload-drift'
        : 'signal-command-drift'
      : 'signal-path-drift',
    persisted: { receipt: false, checkpoint: false, cursor: false },
    supplement: { state: 'skipped', reasonCode: 'replay-no-supplement' },
    guidance:
      'The same signal ID cannot mutate with a changed path, command or digest; present a new payload identity.',
  };
}

/**
 * Pre-lock drift short circuit only. A duplicate receipt is NOT short-circuited
 * here: claiming `unchanged` requires verifying every persisted artifact under
 * the store lock, which the locked pipeline performs.
 */
export function replayShortCircuit(
  runtime: Runtime,
  scopeKey: string,
  signalId: string,
  classify: ReplayClassifier,
): HostSignalResult | null {
  const first = classify(readHostSignalReceipt(runtime, scopeKey, signalId));
  if (first.decision !== 'new-payload-required') return null;
  return signalDriftResult(signalId, first.checks);
}
