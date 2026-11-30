import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { withMemoryLock } from '../../filesystem/locking/memory-lock.js';
import { backupRegistryRoot } from '../../memory/project/project-registry-files.js';
import { assertNoHighConfidenceSecret } from '../../security/secret-hygiene.js';
import type { BackupProfile } from '../bundle/backup-contract.js';

interface GitBackupSuccess {
  sourceDigest: string;
  bundleDigest: string;
  ref: string;
  commit: string;
  completedAt: string;
}

interface GitBackupPendingPublication {
  bundleId: string;
  sourceDigest: string;
  bundleDigest: string;
  createdAt: string;
}

export interface GitBackupAttempt {
  runId: string;
  stage: 'snapshot' | 'inspect' | 'fetch' | 'commit' | 'push' | 'complete';
  outcome:
    | 'success'
    | 'retryable-offline'
    | 'conflict'
    | 'validation-failed'
    | 'failed'
    | 'inconclusive';
  attemptedAt: string;
}

export interface GitBackupState {
  schemaVersion: 2;
  provider: 'git';
  projectId: string;
  remoteUrl: string;
  deviceId: string;
  enabled: boolean;
  profile: BackupProfile;
  includeSensitive: boolean;
  createdAt: string;
  updatedAt: string;
  lastSuccess?: GitBackupSuccess;
  lastAttempt?: GitBackupAttempt;
  /** Export created a pending publication; it never advances the published base. */
  pendingPublication?: GitBackupPendingPublication;
}

function configPath(stateRoot: string, projectId: string): string {
  return join(backupRegistryRoot(stateRoot), 'git', `${projectId}.json`);
}

function validDigest(value: unknown): boolean {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
}

function validateSuccess(value: unknown): GitBackupSuccess | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null) throw new Error('Invalid Git backup success');
  const record = value as Record<string, unknown>;
  if (
    !validDigest(record.sourceDigest) ||
    !validDigest(record.bundleDigest) ||
    typeof record.ref !== 'string' ||
    !/^devices\/dev_[a-f0-9-]+\/main$/.test(record.ref) ||
    typeof record.commit !== 'string' ||
    !/^[a-f0-9]{40,64}$/.test(record.commit) ||
    typeof record.completedAt !== 'string'
  ) {
    throw new Error('Invalid Git backup success');
  }
  return record as unknown as GitBackupSuccess;
}

function validateAttempt(value: unknown): GitBackupAttempt | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null) throw new Error('Invalid Git backup attempt');
  const record = value as Record<string, unknown>;
  const stages = ['snapshot', 'inspect', 'fetch', 'commit', 'push', 'complete'];
  const outcomes = [
    'success',
    'retryable-offline',
    'conflict',
    'validation-failed',
    'failed',
    'inconclusive',
  ];
  if (
    typeof record.runId !== 'string' ||
    !/^[a-f0-9-]+$/.test(record.runId) ||
    !stages.includes(String(record.stage)) ||
    !outcomes.includes(String(record.outcome)) ||
    typeof record.attemptedAt !== 'string'
  ) {
    throw new Error('Invalid Git backup attempt');
  }
  return record as unknown as GitBackupAttempt;
}

function validatePendingPublication(value: unknown): GitBackupPendingPublication | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null)
    throw new Error('Invalid Git backup pending publication');
  const record = value as Record<string, unknown>;
  if (
    typeof record.bundleId !== 'string' ||
    !validDigest(record.sourceDigest) ||
    !validDigest(record.bundleDigest) ||
    typeof record.createdAt !== 'string'
  ) {
    throw new Error('Invalid Git backup pending publication');
  }
  return record as unknown as GitBackupPendingPublication;
}

function validateState(value: unknown, projectId: string): GitBackupState {
  if (typeof value !== 'object' || value === null) throw new Error('Invalid Git backup state');
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 2) {
    throw new UnsupportedSchemaError(
      'Git backup state',
      record.schemaVersion,
      2,
      'Keep the old configuration untouched; reconfigure the Git backup remote with the current schema 2 writer.',
    );
  }
  if (
    record.provider !== 'git' ||
    record.projectId !== projectId ||
    typeof record.remoteUrl !== 'string' ||
    normalizeRemoteUrl(record.remoteUrl) !== record.remoteUrl ||
    typeof record.deviceId !== 'string' ||
    !/^dev_[a-f0-9-]+$/.test(record.deviceId) ||
    typeof record.enabled !== 'boolean' ||
    !['durable', 'full'].includes(String(record.profile)) ||
    typeof record.includeSensitive !== 'boolean' ||
    (record.profile === 'full' && record.includeSensitive !== true) ||
    typeof record.createdAt !== 'string' ||
    typeof record.updatedAt !== 'string'
  ) {
    throw new Error('Invalid Git backup state');
  }
  const lastSuccess = validateSuccess(record.lastSuccess);
  const lastAttempt = validateAttempt(record.lastAttempt);
  const pendingPublication = validatePendingPublication(record.pendingPublication);
  return {
    ...(record as unknown as GitBackupState),
    ...(lastSuccess ? { lastSuccess } : {}),
    ...(lastAttempt ? { lastAttempt } : {}),
    ...(pendingPublication ? { pendingPublication } : {}),
  };
}

export function normalizeRemoteUrl(input: string): string {
  const value = input.trim();
  if (!value || value.includes('\0') || /\s/.test(value)) {
    throw new Error('Git backup remote must be a non-empty URL or absolute path');
  }
  if (isAbsolute(value)) return resolve(value);
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Git backup remote must be a URL or absolute path');
  }
  if (
    !['https:', 'ssh:', 'git:'].includes(parsed.protocol) ||
    !parsed.hostname ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error('Git backup remote must not contain credentials, query, or fragment');
  }
  return parsed.toString();
}

export function readGitBackupState(
  stateRoot: string,
  projectId: string,
): GitBackupState | undefined {
  const path = configPath(stateRoot, projectId);
  if (!existsSync(path)) return undefined;
  return validateState(
    JSON.parse(
      readBoundedRegularFile(path, { maxBytes: 64 * 1024, subject: 'Git backup state' }).content,
    ),
    projectId,
  );
}

export function writeGitBackupState(stateRoot: string, state: GitBackupState): void {
  const root = backupRegistryRoot(stateRoot);
  const path = configPath(stateRoot, state.projectId);
  validateState(state, state.projectId);
  assertNoHighConfidenceSecret([state.remoteUrl], 'Git backup remote');
  withMemoryLock(
    root,
    () => {
      assertSafePath(root, path);
      atomicWrite(path, `${JSON.stringify(state, null, 2)}\n`, 0o600);
    },
    [],
    { directoryMode: 0o700 },
  );
}

export function initialGitBackupState(projectId: string, remoteUrl: string): GitBackupState {
  const now = new Date().toISOString();
  return {
    schemaVersion: 2,
    provider: 'git',
    projectId,
    remoteUrl: normalizeRemoteUrl(remoteUrl),
    deviceId: `dev_${randomUUID()}`,
    enabled: false,
    profile: 'durable',
    includeSensitive: false,
    createdAt: now,
    updatedAt: now,
  };
}
