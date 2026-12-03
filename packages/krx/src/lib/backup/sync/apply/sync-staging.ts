import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { readBoundedRegularFile } from '../../../filesystem/bounded-file.js';
import { toPosixPath } from '../../../filesystem/posix-path.js';
import type { BackupResourceContent } from '../../bundle/backup-contract.js';
import { discoverBackupFiles, readBackupFile } from '../../bundle/backup-files.js';
import {
  maximumSyncProposalBytes,
  type SyncProposal,
  sha256Bytes,
  syncStagingDigest,
  syncStagingDir,
  syncStateRoot,
  validSyncDigest,
} from '../sync-contract.js';
import { triggerSyncTestFault } from '../sync-test-faults.js';

/**
 * Materialize inspected bundle resources under per-device state, never memory.
 * Resources are stored as the exact bundle bytes so staging digests always
 * match the raw-byte source digests of the proposal.
 */
export function writeSyncStaging(
  stateRoot: string,
  proposal: SyncProposal,
  resources: BackupResourceContent[],
  bundleRoot: string,
): void {
  const serialized = `${JSON.stringify(proposal, null, 2)}\n`;
  if (Buffer.byteLength(serialized, 'utf8') > maximumSyncProposalBytes) {
    throw new Error(
      `Sync proposal exceeds the ${maximumSyncProposalBytes} byte staging budget; refusing to stage an unreadable proposal`,
    );
  }
  const dir = syncStagingDir(stateRoot, proposal.proposalId);
  const resourceRoot = join(dir, 'resources');
  assertSafePath(syncStateRoot(stateRoot), dir);
  const bundleResourceRoot = resolve(bundleRoot, 'resources');
  for (const resource of resources) {
    const path = resolve(resourceRoot, ...resource.path.split('/'));
    assertSafePath(resourceRoot, path);
    const sourcePath = resolve(bundleResourceRoot, ...resource.path.split('/'));
    assertSafePath(bundleResourceRoot, sourcePath);
    const bytes = readBackupFile(sourcePath, 2 * 1024 * 1024, 'Sync staging source');
    if (sha256Bytes(bytes) !== resource.sha256) {
      throw new Error(`Sync staging source digest mismatch: ${resource.path}`);
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes, { mode: 0o600 });
  }
  // Test-only seam: a crash here leaves real staged resources without the
  // authorization proposal, exactly like a power loss mid-staging.
  triggerSyncTestFault('staging-resources-written');
  atomicWrite(join(dir, 'proposal.json'), serialized, 0o600);
}

function validStagedResource(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  const nullableDigest = (candidate: unknown) => candidate === null || validSyncDigest(candidate);
  const actions = [
    'initial-adoption',
    'already-present',
    'update-fast-forward',
    'local-ahead',
    'conflict',
  ];
  return (
    typeof record.key === 'string' &&
    (record.kind === 'record' || record.kind === 'profile') &&
    (record.memoryId === null || typeof record.memoryId === 'string') &&
    (record.profileKey === null || typeof record.profileKey === 'string') &&
    (record.namespace === null || typeof record.namespace === 'string') &&
    typeof record.resourcePath === 'string' &&
    (record.bodyPath === null || typeof record.bodyPath === 'string') &&
    validSyncDigest(record.resourceSha256) &&
    (record.bodySha256 === null || validSyncDigest(record.bodySha256)) &&
    actions.includes(String(record.action)) &&
    validSyncDigest(record.remoteDigest) &&
    nullableDigest(record.parentDigest) &&
    Array.isArray(record.baseDigests) &&
    record.baseDigests.every(validSyncDigest) &&
    nullableDigest(record.localDigest)
  );
}

function validStagedProposal(value: unknown): value is SyncProposal {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 2) {
    throw new UnsupportedSchemaError('Sync staging proposal', record.schemaVersion, 2);
  }
  const nullableString = (candidate: unknown) =>
    candidate === null || typeof candidate === 'string';
  return (
    record.action === 'sync' &&
    validSyncDigest(record.proposalId) &&
    typeof record.bundleId === 'string' &&
    validSyncDigest(record.bundleDigest) &&
    validSyncDigest(record.sourceDigest) &&
    (record.scope === 'project' || record.scope === 'global') &&
    nullableString(record.sourceProjectId) &&
    nullableString(record.projectId) &&
    nullableString(record.storeId) &&
    nullableString(record.workspaceId) &&
    record.provider === 'local-bundle' &&
    (record.rootKind === 'central-project' || record.rootKind === 'global-personal') &&
    nullableString(record.targetProjectRoot) &&
    typeof record.targetMemoryRoot === 'string' &&
    validSyncDigest(record.stagingDigest) &&
    validSyncDigest(record.baseDigest) &&
    typeof record.expiresOn === 'string' &&
    Array.isArray(record.records) &&
    record.records.every(validStagedResource) &&
    (record.controls === null || typeof record.controls === 'object') &&
    Array.isArray(record.conflicts) &&
    typeof record.excludedResources === 'number'
  );
}

/** Read the staged proposal as the durable record of a previous apply. */
export function readSyncStagedProposal(stateRoot: string, proposalId: string): SyncProposal {
  const path = join(syncStagingDir(stateRoot, proposalId), 'proposal.json');
  if (!existsSync(path)) {
    throw new Error(`Sync staging is missing for proposal ${proposalId}`);
  }
  const value: unknown = JSON.parse(
    readBoundedRegularFile(path, {
      maxBytes: maximumSyncProposalBytes,
      subject: 'Sync staging proposal',
    }).content,
  );
  if (!validStagedProposal(value) || value.proposalId !== proposalId) {
    throw new Error('Sync staging proposal identity is invalid');
  }
  return value;
}

/**
 * Re-read staging inside apply and verify every identity against the freshly
 * recomputed proposal. Any tampering or drift fails closed before writes.
 */
export function readSyncStaging(stateRoot: string, proposal: SyncProposal): Map<string, string> {
  const dir = syncStagingDir(stateRoot, proposal.proposalId);
  if (!existsSync(dir)) {
    throw new Error(`Sync staging is missing for proposal ${proposal.proposalId}`);
  }
  const stagedProposal = readSyncStagedProposal(stateRoot, proposal.proposalId);
  if (
    stagedProposal.bundleDigest !== proposal.bundleDigest ||
    stagedProposal.targetProjectRoot !== proposal.targetProjectRoot ||
    stagedProposal.stagingDigest !== proposal.stagingDigest
  ) {
    throw new Error('Sync staging proposal identity does not match the recomputed proposal');
  }
  const resourceRoot = join(dir, 'resources');
  const expected = stagedResources(stagedProposal);
  const discovered = existsSync(resourceRoot) ? discoverBackupFiles(resourceRoot) : [];
  const contents = new Map<string, string>();
  const diskResources: Array<{ path: string; sha256: string }> = [];
  for (const resource of expected) {
    const path = resolve(resourceRoot, ...resource.path.split('/'));
    assertSafePath(resourceRoot, path);
    const bytes = readBackupFile(path, 2 * 1024 * 1024, 'Sync staging resource');
    const digest = sha256Bytes(bytes);
    if (digest !== resource.sha256) {
      throw new Error(`Sync staging digest mismatch: ${resource.path}`);
    }
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    contents.set(resource.path, content);
    diskResources.push({ path: resource.path, sha256: digest });
  }
  const discoveredPaths = discovered
    .map((path) => toPosixPath(relative(resourceRoot, path)))
    .sort();
  const expectedPaths = expected.map((resource) => resource.path).sort();
  if (JSON.stringify(discoveredPaths) !== JSON.stringify(expectedPaths)) {
    throw new Error('Sync staging resources do not match the proposal');
  }
  const diskDigest = syncStagingDigest(diskResources);
  if (diskDigest !== proposal.stagingDigest) throw new Error('Sync staging digest mismatch');
  return contents;
}

/** Resource paths the staging must carry: every record pair, profile, control. */
function stagedResources(proposal: SyncProposal): Array<{ path: string; sha256: string }> {
  const resources: Array<{ path: string; sha256: string }> = [];
  for (const record of proposal.records) {
    resources.push({ path: record.resourcePath, sha256: record.resourceSha256 });
    if (record.bodyPath && record.bodySha256) {
      resources.push({ path: record.bodyPath, sha256: record.bodySha256 });
    }
  }
  if (proposal.controls) {
    resources.push({
      path: proposal.controls.resourcePath,
      sha256: proposal.controls.resourceSha256,
    });
  }
  return resources;
}
