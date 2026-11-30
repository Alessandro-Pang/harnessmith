import type { MemoryDocumentKind, MemoryDocumentType } from '../../memory/storage/memory-digest.js';
import type { MemoryNamespace } from '../../memory/storage/memory-identity.js';
import type {
  DeletionControlEntry,
  ProfileDeletionControlEntry,
} from '../bundle/backup-contract.js';

/**
 * Sync schema 2 (design §3.6, WP7). Identity is the stable memoryId / profile
 * key; versions compare by contentDigest only. Published and applied bases are
 * separate sections and never overwrite each other. Schema 1 proposals,
 * journals and bases fail closed with unsupported-schema.
 */
const syncRecordActions = [
  'initial-adoption',
  'already-present',
  'update-fast-forward',
  'local-ahead',
  'conflict',
] as const;
export type SyncRecordAction = (typeof syncRecordActions)[number];

export type SyncConflictReason =
  | 'local-untracked'
  | 'both-changed'
  | 'local-deleted'
  | 'remote-deleted'
  | 'deletion-conflict'
  | 'base-unavailable'
  | 'identity-duplicate'
  | 'path-collision'
  | 'project-identity-conflict'
  | 'remote-alias-conflict'
  | 'unsafe-target'
  | 'invalid-record'
  | 'namespace-scope'
  | 'sync-budget-exceeded';

export interface SyncTypedIdentity {
  type: MemoryDocumentType;
  kind: MemoryDocumentKind;
}

export interface SyncResourceProposal {
  /** Stable identity key: `record:<namespace-id>:<memoryId>` or `profile:<key>`. */
  key: string;
  kind: 'record' | 'profile';
  memoryId: string | null;
  profileKey: string | null;
  namespace: MemoryNamespace | null;
  typedIdentity: SyncTypedIdentity | null;
  resourcePath: string;
  bodyPath: string | null;
  /** Raw file digests for staging verification (not content digests). */
  resourceSha256: string;
  bodySha256: string | null;
  remoteDigest: string;
  parentDigest: string | null;
  baseDigests: string[];
  localDigest: string | null;
  action: SyncRecordAction;
  conflictReason?: SyncConflictReason;
}

export interface SyncControlsProposal {
  resourcePath: 'control/deletions.json';
  resourceSha256: string;
  controlDigest: string;
  entries: DeletionControlEntry[];
  profileEntries: ProfileDeletionControlEntry[];
  action: 'ingest' | 'already-ingested';
}

export interface SyncConflict {
  path: string;
  reasonCode: SyncConflictReason;
}

export interface SyncProposal {
  schemaVersion: 2;
  action: 'sync';
  proposalId: string;
  bundleId: string;
  bundleDigest: string;
  sourceDigest: string;
  scope: 'project' | 'global';
  sourceProjectId: string | null;
  projectId: string | null;
  storeId: string | null;
  workspaceId: string | null;
  provider: 'local-bundle';
  rootKind: 'central-project' | 'global-personal';
  targetProjectRoot: string | null;
  targetMemoryRoot: string;
  stagingDigest: string;
  baseDigest: string;
  expiresOn: string;
  records: SyncResourceProposal[];
  controls: SyncControlsProposal | null;
  conflicts: SyncConflict[];
  excludedResources: number;
}

export const syncJournalStatuses = [
  'pending',
  'conflict',
  'validation-failed',
  'controls-applied',
  'records-committed',
  'complete',
  'rollback-incomplete',
] as const;
export type SyncJournalStatus = (typeof syncJournalStatuses)[number];

export interface SyncJournal {
  schemaVersion: 2;
  proposalId: string;
  bundleId: string;
  bundleDigest: string;
  sourceDigest: string;
  sourceProjectId: string | null;
  scope: 'project' | 'global';
  targetProjectRoot: string | null;
  targetMemoryRoot: string;
  stagingDigest: string;
  expiresOn: string;
  status: SyncJournalStatus;
  updatedAt: string;
  appliedKeys: string[];
  controlsApplied: boolean;
  conflicts: SyncConflict[];
}

export interface SyncBaseEntry {
  key: string;
  kind: 'record' | 'profile';
  memoryId: string | null;
  profileKey: string | null;
  namespace: MemoryNamespace | null;
  typedIdentity: SyncTypedIdentity | null;
  contentDigest: string;
  parentContentDigest: string | null;
  resourcePath: string;
}

export interface SyncBasePublication {
  deviceId: string;
  branch: string;
  remoteCommit: string;
  bundleId: string;
  sourceDigest: string;
  bundleDigest: string;
  publishedAt: string;
  entries: Record<string, SyncBaseEntry>;
}

export interface SyncBaseApplication {
  bundleId: string;
  sourceDigest: string;
  bundleDigest: string;
  appliedAt: string;
  entries: Record<string, SyncBaseEntry>;
}

export interface SyncBase {
  schemaVersion: 2;
  scope: 'project' | 'global';
  projectRoot: string | null;
  projectId: string | null;
  published: SyncBasePublication | null;
  applied: SyncBaseApplication | null;
  updatedAt: string;
}

export const maximumSyncDurableBytes = 16 * 1024 * 1024;
export const maximumSyncProposalBytes = 1024 * 1024;
export const maximumSyncResources = 512;

export {
  profileIdentityKey,
  recordIdentityKey,
  sha256Bytes,
  syncBaseDigest,
  syncBasePath,
  syncJournalPath,
  syncStagingDigest,
  syncStagingDir,
  syncStateRoot,
  trustedBaseDigests,
  validSyncDigest,
} from './sync-paths.js';
