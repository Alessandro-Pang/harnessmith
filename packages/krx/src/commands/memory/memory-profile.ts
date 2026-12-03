import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import {
  maximumUserProfileKeyLength,
  userProfileKeyPattern,
} from '../../lib/filesystem/user-profile-record.js';
import {
  type MemoryWriteCandidate,
  type MemoryWriteResult,
  output,
} from '../../lib/memory/core/memory-write.js';
import { registeredDimension } from '../../lib/memory/profile/dimension-registry.js';
import {
  forgetProfileEntry,
  profileAutopilotState,
  profileCapacity,
  readProfileEntries,
  reconcileProfileEntry,
  setProfileAutopilotState,
} from '../../lib/memory/profile/profile-store.js';
import { memorySchemaVersion } from '../../lib/memory/storage/memory-identity.js';
import { storageDbPath } from '../../lib/memory/storage/storage-db.js';
import { StorageFailureError } from '../../lib/memory/storage/storage-errors.js';
import { detectStorageLayout } from '../../lib/memory/storage/storage-layout.js';
import {
  withStorageRead,
  withStorageTransaction,
} from '../../lib/memory/storage/storage-transaction.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Io, Runtime } from '../../types.js';

/**
 * Schema 2 profile commands: the current profile lives only in the global
 * root's `profile_entries`. `profile.md` is neither read nor written.
 */
type ProfileEvidence = 'explicit' | 'observed';
type Confidence = 'high' | 'medium' | 'low';

export interface ProfileOptions {
  key: string;
  conclusion: string;
  evidence: ProfileEvidence;
  confidence: Confidence;
  userDirected?: boolean;
  sourceRef?: string;
  expectedDigest?: string;
  json?: boolean;
}

export interface RemoveProfileOptions {
  key: string;
  json?: boolean;
}

export interface ProfileAutopilotOptions {
  state: 'enabled' | 'paused';
  json?: boolean;
}

export interface ProfileListReport {
  version: 1;
  state: 'uninitialized' | 'ready';
  autopilot: 'enabled' | 'paused' | null;
  entries: ReturnType<typeof readProfileEntries>;
}

/** Read-only current-profile projection used by hosts that start without the entry file. */
export function listProfile(
  runtime: Runtime,
  { json = false }: { json?: boolean } = {},
  io: Io = console,
): ProfileListReport {
  const layout = detectStorageLayout(runtime.memoryHome);
  // Only a genuinely absent root is uninitialized. Legacy Markdown fails closed
  // with the unified unsupported-schema contract and an occupied layout is a
  // storage error; neither is silently reported as an empty profile, and this
  // read never creates, migrates or repairs anything.
  if (layout === 'legacy') {
    throw new UnsupportedSchemaError('Memory root layout', 'legacy-markdown', memorySchemaVersion);
  }
  if (layout === 'occupied') {
    throw new StorageFailureError(
      'layout-occupied',
      `Memory root is not a managed schema 2 layout: ${runtime.memoryHome}`,
    );
  }
  if (layout === 'absent') {
    const report: ProfileListReport = {
      version: 1,
      state: 'uninitialized',
      autopilot: null,
      entries: [],
    };
    if (json) io.log(JSON.stringify(report, null, 2));
    return report;
  }
  const report = withStorageRead(
    runtime,
    'global',
    (db): ProfileListReport => ({
      version: 1,
      state: 'ready',
      autopilot: profileAutopilotState(db),
      entries: readProfileEntries(db),
    }),
  );
  if (json) io.log(JSON.stringify(report, null, 2));
  else {
    for (const entry of report.entries) {
      io.log(`${entry.key} | ${entry.value} | ${entry.evidence} | ${entry.confidence}`);
    }
  }
  return report;
}

function profileResult(action: MemoryWriteCandidate['action'], path: string): MemoryWriteCandidate {
  return { version: 1, action, kind: 'profile', path, reference: 'memory:profile' };
}

export function reconcileProfile(
  runtime: Runtime,
  options: ProfileOptions,
  io: Io = console,
): MemoryWriteResult {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret(
    [options.key, options.conclusion, options.evidence, options.confidence, options.sourceRef],
    'User profile',
  );
  registeredDimension(options.key);
  if (!['explicit', 'observed'].includes(options.evidence)) {
    throw new Error('Automatic profile reconciliation accepts only explicit or observed evidence');
  }
  if (!['high', 'medium', 'low'].includes(options.confidence)) {
    throw new Error(`Invalid profile confidence: ${options.confidence}`);
  }
  if (options.evidence !== 'explicit' || options.confidence !== 'high') {
    throw new Error(
      'Automatic profile reconciliation requires explicit evidence with high confidence',
    );
  }
  let result: MemoryWriteCandidate;
  try {
    result = withStorageTransaction(runtime, 'global', ({ root, db, now }) => {
      const reconciled = reconcileProfileEntry(
        db,
        {
          key: options.key,
          value: options.conclusion,
          evidence: options.evidence,
          confidence: options.confidence,
          sourceRef: options.sourceRef ?? `explicit:${now.slice(0, 10)}`,
          ...(options.userDirected === undefined ? {} : { userDirected: options.userDirected }),
          ...(options.expectedDigest === undefined
            ? {}
            : { expectedDigest: options.expectedDigest }),
        },
        now,
      );
      if (reconciled.action === 'blocked') {
        if (reconciled.reasonCode === 'profile-paused') {
          throw new Error('User profile autopilot is paused');
        }
        if (reconciled.reasonCode === 'capacity-blocked') {
          throw new Error(
            `User profile capacity is ${profileCapacity} active entries; remove one before adding`,
          );
        }
        throw new Error(
          'Automatic profile reconciliation requires explicit evidence with high confidence',
        );
      }
      if (reconciled.action === 'conflict') {
        throw new Error(`User profile conflict: ${options.key} changed since the expected digest`);
      }
      return profileResult(reconciled.action, storageDbPath(root));
    });
  } catch (error) {
    if (error instanceof Error && /Invalid profile autopilot state/.test(error.message)) {
      throw new Error('Memory preflight failed: invalid profile autopilot state');
    }
    throw error;
  }
  return output(result, Boolean(options.json), io);
}

export function setProfileAutopilot(
  runtime: Runtime,
  options: ProfileAutopilotOptions,
  io: Io = console,
): MemoryWriteResult {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret([options.state], 'User profile autopilot request');
  if (!['enabled', 'paused'].includes(options.state)) {
    throw new Error(`Invalid profile autopilot state: ${options.state}`);
  }
  const result = withStorageTransaction(runtime, 'global', ({ root, db }) => {
    const action = setProfileAutopilotState(db, options.state);
    return profileResult(action, storageDbPath(root));
  });
  return output(result, Boolean(options.json), io);
}

export function removeProfileEntry(
  runtime: Runtime,
  options: RemoveProfileOptions,
  io: Io = console,
): MemoryWriteResult {
  assertRuntimeCanMutate(runtime);
  assertNoHighConfidenceSecret([options.key], 'User profile forget request');
  if (
    !userProfileKeyPattern.test(options.key) ||
    options.key.length > maximumUserProfileKeyLength
  ) {
    throw new Error(
      'Profile key must be 1-100 characters using lowercase ASCII letters, digits, dots, or hyphens',
    );
  }
  // Forget requires an explicit registered dimension; a free-form or guessed key
  // fails closed instead of silently no-op'ing. The CLI never auto-selects an entry.
  registeredDimension(options.key);
  const result = withStorageTransaction(runtime, 'global', ({ root, db, now }) => {
    const removed = forgetProfileEntry(db, options.key, now);
    if (!removed) return profileResult('unchanged', storageDbPath(root));
    const persisted = db
      .prepare('SELECT COUNT(*) AS total FROM profile_entries WHERE key = ?')
      .get(options.key) as { total: number };
    if (persisted.total !== 0) {
      throw new Error(`Profile forget postcondition failed: ${options.key}`);
    }
    return profileResult('updated', storageDbPath(root));
  });
  return output(result, Boolean(options.json), io);
}
