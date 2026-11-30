import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import type { Runtime } from '../../types.js';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { withExclusiveDirectoryLock } from '../filesystem/locking/exclusive-lock.js';
import { withUserDataCoordinationLocks } from '../filesystem/locking/user-data-lock.js';
import { sha256Text } from '../memory/storage/canonical-json.js';
import {
  type HostSignalCheckpoint,
  type HostSignalCursor,
  type HostSignalReceipt,
  validateHostSignalReceipt,
} from './host-signal-contract.js';

/**
 * Device-local host signal store (WP6). Receipts, frozen checkpoints and the
 * consumption cursor live under the runtime state root — never inside the
 * Memory storage layout, never synced, never a second Task fact source.
 * Every write is SafePath-checked, locked and atomic; the cursor is written
 * last by the pipeline, never here.
 */

const maximumSignalFileBytes = 256 * 1024;
const signalFileMode = 0o600;
const signalDirectoryMode = 0o700;

export interface HostSignalPaths {
  root: string;
  payloads: string;
  receipts: string;
  checkpoints: string;
  cursor: string;
}

/** Stable per-project directory key; unbound checkouts fall back to a path digest. */
export function hostSignalScopeKey(projectId: string | null, projectRoot: string): string {
  if (projectId) return projectId;
  return `path-${sha256Text(projectRoot).slice('sha256:'.length, 'sha256:'.length + 16)}`;
}

export function hostSignalPaths(runtime: Runtime, scopeKey: string): HostSignalPaths {
  if (!/^[a-zA-Z0-9_-]+$/u.test(scopeKey))
    throw new Error(`Invalid host signal scope key: ${scopeKey}`);
  const root = join(runtime.stateRoot, 'host-signals', scopeKey);
  return {
    root,
    payloads: join(root, 'payloads'),
    receipts: join(root, 'receipts'),
    checkpoints: join(root, 'checkpoints'),
    cursor: join(root, 'cursor.json'),
  };
}

export function signalReceiptPath(paths: HostSignalPaths, signalId: string): string {
  return join(paths.receipts, `${signalId}.json`);
}

export function signalPayloadPath(paths: HostSignalPaths, signalId: string): string {
  return join(paths.payloads, `${signalId}.json`);
}

export function signalCheckpointPath(paths: HostSignalPaths, signalId: string): string {
  return join(paths.checkpoints, `${signalId}.json`);
}

function readSignalJson(path: string, subject: string): unknown {
  const file = readBoundedRegularFile(path, { maxBytes: maximumSignalFileBytes, subject });
  try {
    return JSON.parse(file.content);
  } catch (error) {
    throw new Error(`${subject} contains invalid JSON: ${path}`, { cause: error });
  }
}

export function readHostSignalReceipt(
  runtime: Runtime,
  scopeKey: string,
  signalId: string,
): HostSignalReceipt | null {
  const path = signalReceiptPath(hostSignalPaths(runtime, scopeKey), signalId);
  if (!existsSync(path)) return null;
  return validateHostSignalReceipt(readSignalJson(path, 'Host signal receipt'));
}

export function readHostSignalCursor(runtime: Runtime, scopeKey: string): HostSignalCursor | null {
  const path = hostSignalPaths(runtime, scopeKey).cursor;
  if (!existsSync(path)) return null;
  const value = readSignalJson(path, 'Host signal cursor') as HostSignalCursor;
  if (value?.schemaVersion !== 1 || typeof value.lastSignalId !== 'string') {
    throw new Error(`Invalid host signal cursor: ${path}`);
  }
  return value;
}

/**
 * Read a frozen checkpoint for replay verification. Identity fields are checked
 * by the caller; invalid JSON or an unreadable path throws so a drifted or
 * occupied artifact is never mistaken for a missing stage.
 */
export function readHostSignalCheckpoint(
  runtime: Runtime,
  scopeKey: string,
  signalId: string,
): HostSignalCheckpoint | null {
  const path = signalCheckpointPath(hostSignalPaths(runtime, scopeKey), signalId);
  if (!existsSync(path)) return null;
  return readSignalJson(path, 'Host signal checkpoint') as HostSignalCheckpoint;
}

function writeSignalFile(path: string, value: unknown): void {
  atomicWrite(path, `${JSON.stringify(value, null, 2)}\n`, signalFileMode);
}

/**
 * Run one locked signal-store operation. The caller decides the write order
 * (receipt → checkpoint → cursor last); this helper only owns the lock and
 * directory creation.
 */
export function withHostSignalStore<T>(
  runtime: Runtime,
  scopeKey: string,
  operation: (paths: HostSignalPaths) => T,
): T {
  const paths = hostSignalPaths(runtime, scopeKey);
  assertSafePath(runtime.stateRoot, paths.root);
  return withUserDataCoordinationLocks([paths.root], [], () =>
    withExclusiveDirectoryLock(
      paths.root,
      'Host signal',
      () => {
        for (const directory of [paths.payloads, paths.receipts, paths.checkpoints]) {
          assertSafePath(paths.root, directory);
          if (!existsSync(directory)) {
            mkdirSync(directory, { recursive: true, mode: signalDirectoryMode });
          }
        }
        return operation(paths);
      },
      { directoryMode: signalDirectoryMode },
    ),
  );
}

export function persistSignalPayload(
  paths: HostSignalPaths,
  signalId: string,
  payloadText: string,
): string {
  const path = signalPayloadPath(paths, signalId);
  assertSafePath(paths.root, path);
  atomicWrite(path, payloadText, signalFileMode);
  return path;
}

export function persistSignalReceipt(paths: HostSignalPaths, receipt: HostSignalReceipt): string {
  validateHostSignalReceipt(receipt);
  const path = signalReceiptPath(paths, receipt.signalId);
  assertSafePath(paths.root, path);
  writeSignalFile(path, receipt);
  return path;
}

export function persistSignalCheckpoint(
  paths: HostSignalPaths,
  checkpoint: HostSignalCheckpoint,
): string {
  const path = signalCheckpointPath(paths, checkpoint.signalId);
  assertSafePath(paths.root, path);
  writeSignalFile(path, checkpoint);
  return path;
}

/** The consumption cursor is always the final write of a signal pipeline. */
export function persistSignalCursor(paths: HostSignalPaths, cursor: HostSignalCursor): string {
  assertSafePath(paths.root, paths.cursor);
  writeSignalFile(paths.cursor, cursor);
  return paths.cursor;
}
