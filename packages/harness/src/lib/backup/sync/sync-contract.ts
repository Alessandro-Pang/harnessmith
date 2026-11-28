import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { canonicalPath } from '@harnessmith/shared/filesystem/path';
import { sha256Prefixed as sha256Text } from '@harnessmith/shared/text/sha256';
import { backupRegistryRoot } from '../../memory/project/project-registry-files.js';

export const syncActions = [
  'create',
  'already-present',
  'update-fast-forward',
  'local-ahead',
  'conflict',
] as const;
type SyncAction = (typeof syncActions)[number];

type SyncConflictReason =
  | 'local-untracked'
  | 'both-changed'
  | 'local-deleted'
  | 'remote-deleted'
  | 'identity-duplicate'
  | 'invalid-durable-document'
  | 'project-identity-conflict'
  | 'remote-alias-conflict'
  | 'path-collision'
  | 'unsafe-target'
  | 'sync-budget-exceeded';

export interface SyncIdentity {
  kind: 'finding' | 'experience';
  digest: string;
}

export interface SyncResourceProposal {
  path: string;
  identity: SyncIdentity | null;
  sourceDigest: string | null;
  baseDigest: string | null;
  localDigest: string | null;
  action: SyncAction;
  targetPath: string;
}

export interface SyncConflict {
  path: string;
  reasonCode: SyncConflictReason;
}

export interface SyncProposal {
  schemaVersion: 1;
  action: 'sync';
  proposalId: string;
  bundleId: string;
  bundleDigest: string;
  sourceDigest: string;
  sourceProjectId: string;
  projectId: string | null;
  storeId: string | null;
  workspaceId: string | null;
  provider: 'local-bundle';
  remoteRevision: string;
  rootKind: 'central-project';
  targetProjectRoot: string;
  targetMemoryRoot: string;
  stagingDigest: string;
  baseDigest: string;
  expiresOn: string;
  resources: SyncResourceProposal[];
  conflicts: SyncConflict[];
  excludedResources: number;
}

export const syncJournalStatuses = [
  'pending',
  'conflict',
  'validation-failed',
  'partially-applied',
  'rollback-incomplete',
  'complete',
] as const;
export type SyncJournalStatus = (typeof syncJournalStatuses)[number];

export interface SyncJournal {
  schemaVersion: 1;
  proposalId: string;
  bundleId: string;
  bundleDigest: string;
  sourceDigest: string;
  sourceProjectId: string;
  targetProjectRoot: string;
  targetMemoryRoot: string;
  stagingDigest: string;
  expiresOn: string;
  status: SyncJournalStatus;
  updatedAt: string;
  appliedPaths: string[];
  conflicts: SyncConflict[];
}

export interface SyncBaseEntry {
  sha256: string;
  identity: SyncIdentity;
}

export interface SyncBase {
  schemaVersion: 1;
  projectRoot: string;
  projectId: string | null;
  lastBundleDigest: string | null;
  entries: Record<string, SyncBaseEntry>;
  updatedAt: string;
}

export const maximumSyncDurableBytes = 16 * 1024 * 1024;

/** Serialized proposal budget; identical to the staging proposal read budget. */
export const maximumSyncProposalBytes = 1024 * 1024;

/**
 * Schema-derived front guard: one proposal resource entry costs roughly
 * 0.5-2 KiB (path, identity, three digests, action, absolute target path), so
 * 512 resources keep a typical proposal well under maximumSyncProposalBytes.
 * The measured serialization check in plan and staging stays authoritative.
 */
export const maximumSyncResources = 512;

/** Digest exact file bytes; never digest replacement-decoded text. */
export function sha256Bytes(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

export function validSyncDigest(value: unknown): value is string {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
}

export function syncStateRoot(stateRoot: string): string {
  return join(backupRegistryRoot(stateRoot), 'sync');
}

function syncProposalHex(proposalId: string): string {
  if (!validSyncDigest(proposalId)) throw new Error('Invalid sync proposal ID');
  return proposalId.slice('sha256:'.length);
}

export function syncStagingDir(stateRoot: string, proposalId: string): string {
  return join(syncStateRoot(stateRoot), 'staging', syncProposalHex(proposalId));
}

export function syncPreImageDir(stateRoot: string, proposalId: string): string {
  return join(syncStateRoot(stateRoot), 'pre-images', syncProposalHex(proposalId));
}

export function syncJournalPath(stateRoot: string, proposalId: string): string {
  return join(syncStateRoot(stateRoot), 'journal', `${syncProposalHex(proposalId)}.json`);
}

/**
 * Per-project base journal key. Mirrors the binding normalization so the same
 * checkout always resolves to the same base file without a shared manifest.
 */
export function syncBasePath(stateRoot: string, projectRoot: string): string {
  const canonical = canonicalPath(projectRoot).normalize('NFC');
  const normalized =
    process.platform === 'win32' || process.platform === 'darwin'
      ? canonical.toLocaleLowerCase('en-US')
      : canonical;
  const digest = createHash('sha256').update(normalized).digest('hex');
  return join(syncStateRoot(stateRoot), 'base', `${digest}.json`);
}

export function syncStagingDigest(
  resources: ReadonlyArray<{ path: string; sha256: string }>,
): string {
  const identity = resources
    .map(({ path, sha256 }) => ({ path, sha256 }))
    .sort((left, right) => left.path.localeCompare(right.path));
  return sha256Text(JSON.stringify(identity));
}

export function syncBaseDigest(entries: Record<string, SyncBaseEntry>): string {
  const identity = Object.keys(entries)
    .sort()
    .map((path) => [path, entries[path]?.sha256, entries[path]?.identity]);
  return sha256Text(JSON.stringify(identity));
}
