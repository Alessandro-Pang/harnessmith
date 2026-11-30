import { resolve } from 'node:path';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Io, Runtime } from '../../types.js';
import type { HandoffStorageOptions } from '../memory/handoff/handoff-store.js';
import { resolveProjectMemoryContext } from '../memory/project/project-memory-context.js';
import { freezeCheckpoint } from './host-signal-checkpoint.js';
import {
  assertSignalId,
  derivedSignalId,
  type HostSignalInput,
  type HostSignalReceipt,
  type HostSignalResult,
  payloadDigest,
} from './host-signal-contract.js';
import {
  assertHostSignalInput,
  buildHostSignalReceipt,
  makeReplayClassifier,
  type ReplayClassifier,
} from './host-signal-input.js';
import { recoverDuplicateSignal } from './host-signal-replay-recovery.js';
import {
  type DeterministicPaths,
  notPersistedResult,
  type PersistedFlags,
  persistedSignalResult,
  replayShortCircuit,
  signalDriftResult,
} from './host-signal-results.js';
import {
  hostSignalPaths,
  hostSignalScopeKey,
  persistSignalCheckpoint,
  persistSignalCursor,
  persistSignalPayload,
  persistSignalReceipt,
  readHostSignalReceipt,
  signalPayloadPath,
  signalReceiptPath,
  withHostSignalStore,
} from './host-signal-store.js';

/**
 * Deterministic host signal pipeline (design §4.5):
 *
 * ```text
 * signal → minimal receipt + Task/Handoff pointers + workspace identity
 *        → frozen checkpoint (recoverable without the model)
 *        → optional model supplement through the typed writer
 *        → consumption cursor LAST
 * ```
 *
 * The host main session may fail-open; local writes and verification are
 * fail-closed. An identical replay (same signal, path, command and digest) is
 * `unchanged` with zero mutation; any drift returns `new-payload-required`
 * without mutating. A model failure never revokes saved deterministic records,
 * and unwritable storage reports `checkpoint-not-persisted/guided` instead of
 * claiming recovery success. The typed supplement writer is injected by the
 * command layer so this library never depends on commands/.
 */

export interface HostSignalRunOptions {
  json?: boolean | undefined;
  /** Typed writer for the optional model supplement (command-layer injection). */
  commitSupplement?:
    | ((supplement: HandoffStorageOptions) => { action: string; path: string })
    | undefined;
}

type DeterministicOutcome =
  | { kind: 'persisted'; paths: DeterministicPaths }
  | { kind: 'result'; result: HostSignalResult };

/** Receipt + frozen checkpoint under one lock; re-checks replay inside the lock. */
function persistDeterministicRecords(
  runtime: Runtime,
  scopeInput: string,
  scopeKey: string,
  receipt: HostSignalReceipt,
  payloadText: string,
  classify: ReplayClassifier,
  persisted: PersistedFlags,
  now: string,
): DeterministicOutcome {
  return withHostSignalStore(runtime, scopeKey, (paths) => {
    const concurrent = readHostSignalReceipt(runtime, scopeKey, receipt.signalId);
    const replay = classify(concurrent);
    if (replay.decision === 'new-payload-required') {
      return { kind: 'result', result: signalDriftResult(receipt.signalId, replay.checks) };
    }
    if (replay.decision === 'skip-duplicate' && concurrent) {
      return {
        kind: 'result',
        result: recoverDuplicateSignal(
          runtime,
          scopeInput,
          scopeKey,
          paths,
          concurrent,
          payloadText,
          signalReceiptPath(paths, receipt.signalId),
        ),
      };
    }
    persistSignalPayload(paths, receipt.signalId, payloadText);
    const receiptPath = persistSignalReceipt(paths, receipt);
    persisted.receipt = true;
    const checkpoint = freezeCheckpoint(runtime, scopeInput, receipt, receiptPath, now);
    const checkpointPath = persistSignalCheckpoint(paths, checkpoint);
    persisted.checkpoint = true;
    return { kind: 'persisted', paths: { receiptPath, checkpointPath } };
  });
}

/** Optional model supplement; failure never revokes deterministic records. */
function runSupplement(
  input: HostSignalInput,
  commitSupplement: HostSignalRunOptions['commitSupplement'],
  io: Io,
): HostSignalResult['supplement'] {
  if (!input.supplement) {
    return { state: 'skipped', reasonCode: 'model-supplement-not-provided' };
  }
  if (!commitSupplement) return { state: 'skipped', reasonCode: 'typed-writer-unavailable' };
  try {
    const written = commitSupplement(input.supplement);
    return { state: 'committed', reasonCode: `typed-writer-${written.action}`, path: written.path };
  } catch (error) {
    io.error(
      `Host signal supplement failed; deterministic records remain: ${String(
        error instanceof Error ? error.message : error,
      )}`,
    );
    return { state: 'failed', reasonCode: 'typed-writer-failed' };
  }
}

/** Cursor LAST: only after receipt + checkpoint are durable. */
function advanceCursor(
  runtime: Runtime,
  scopeKey: string,
  signalId: string,
  deterministic: DeterministicPaths,
  persisted: PersistedFlags,
): unknown | null {
  try {
    withHostSignalStore(runtime, scopeKey, (lockedPaths) => {
      persistSignalCursor(lockedPaths, {
        schemaVersion: 1,
        lastSignalId: signalId,
        consumedAt: new Date().toISOString(),
        receiptPath: deterministic.receiptPath,
        checkpointPath: deterministic.checkpointPath,
      });
      persisted.cursor = true;
    });
    return null;
  } catch (error) {
    return error;
  }
}

export function processHostSignal(
  runtime: Runtime,
  scopeInput: string,
  input: HostSignalInput,
  io: Io = console,
  { json = false, commitSupplement }: HostSignalRunOptions = {},
): HostSignalResult {
  assertRuntimeCanMutate(runtime);
  assertHostSignalInput(input);
  const context = resolveProjectMemoryContext(runtime, scopeInput);
  const scopeKey = hostSignalScopeKey(
    context.projectId,
    context.projectRoot ?? resolve(scopeInput),
  );
  const digest = payloadDigest(input.payloadText);
  const signalId =
    input.signalId ??
    derivedSignalId({
      event: input.event,
      payloadDigest: digest,
      hostSession: input.host?.session ?? null,
    });
  assertSignalId(signalId);
  const paths = hostSignalPaths(runtime, scopeKey);
  const payloadPath = input.payloadPath ?? signalPayloadPath(paths, signalId);
  const classify = makeReplayClassifier(signalId, payloadPath, digest, input.commandExact);
  const emit = (result: HostSignalResult): HostSignalResult => {
    if (json) io.log(JSON.stringify(result, null, 2));
    else io.log(`${result.status}: ${result.signalId} (${result.reasonCode})`);
    return result;
  };
  const shortCircuit = replayShortCircuit(runtime, scopeKey, signalId, classify);
  if (shortCircuit) return emit(shortCircuit);
  const now = new Date().toISOString();
  const receipt = buildHostSignalReceipt(
    input,
    context,
    scopeInput,
    signalId,
    payloadPath,
    digest,
    now,
  );
  const persisted: PersistedFlags = { receipt: false, checkpoint: false, cursor: false };
  let outcome: DeterministicOutcome;
  try {
    outcome = persistDeterministicRecords(
      runtime,
      scopeInput,
      scopeKey,
      receipt,
      input.payloadText,
      classify,
      persisted,
      now,
    );
  } catch (error) {
    return emit(
      notPersistedResult(
        signalId,
        persisted,
        { state: 'skipped', reasonCode: 'model-supplement-not-provided' },
        error,
        'Host signal storage is not writable; recovery is guided only, not proven.',
      ),
    );
  }
  if (outcome.kind === 'result') return emit(outcome.result);
  const deterministic = outcome.paths;
  const supplement = runSupplement(input, commitSupplement, io);
  const cursorError = advanceCursor(runtime, scopeKey, signalId, deterministic, persisted);
  if (cursorError !== null) {
    return emit(
      notPersistedResult(
        signalId,
        persisted,
        supplement,
        cursorError,
        'Cursor advance failed; the signal is not proven consumed.',
        deterministic,
      ),
    );
  }
  return emit(persistedSignalResult(signalId, deterministic, persisted, supplement));
}
