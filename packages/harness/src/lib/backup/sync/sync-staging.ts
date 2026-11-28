import { chmodSync, existsSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { atomicWrite } from '@harnessmith/shared/filesystem/atomic-write';
import { assertSafePath } from '@harnessmith/shared/filesystem/path';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { toPosixPath } from '../../filesystem/posix-path.js';
import type { BackupResourceContent } from '../bundle/backup-contract.js';
import { discoverBackupFiles, readBackupFile } from '../bundle/backup-files.js';
import { readSyncLocalDocument } from './sync-allowlist.js';
import {
  maximumSyncProposalBytes,
  type SyncBase,
  type SyncProposal,
  sha256Bytes,
  syncActions,
  syncPreImageDir,
  syncStagingDigest,
  syncStagingDir,
  syncStateRoot,
  validSyncDigest,
} from './sync-contract.js';

/**
 * Materialize durable bundle resources under per-device state, never memory.
 * Resources are stored as the exact bundle bytes (BOM included) so staging
 * digests always match the raw-byte source digests of the proposal.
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
  atomicWrite(join(dir, 'proposal.json'), serialized, 0o600);
}

const syncActionSet = new Set<string>(syncActions);

function validStagedResource(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  const identity = record.identity;
  const validIdentity =
    identity === null ||
    (typeof identity === 'object' &&
      identity !== null &&
      ((identity as Record<string, unknown>).kind === 'finding' ||
        (identity as Record<string, unknown>).kind === 'experience') &&
      validSyncDigest((identity as Record<string, unknown>).digest));
  const nullableDigest = (candidate: unknown) => candidate === null || validSyncDigest(candidate);
  return (
    typeof record.path === 'string' &&
    typeof record.targetPath === 'string' &&
    syncActionSet.has(String(record.action)) &&
    validIdentity &&
    nullableDigest(record.sourceDigest) &&
    nullableDigest(record.baseDigest) &&
    nullableDigest(record.localDigest)
  );
}

function validStagedProposal(value: unknown): value is SyncProposal {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  const nullableString = (candidate: unknown) =>
    candidate === null || typeof candidate === 'string';
  return (
    record.schemaVersion === 1 &&
    record.action === 'sync' &&
    validSyncDigest(record.proposalId) &&
    typeof record.bundleId === 'string' &&
    validSyncDigest(record.bundleDigest) &&
    validSyncDigest(record.sourceDigest) &&
    typeof record.sourceProjectId === 'string' &&
    nullableString(record.projectId) &&
    nullableString(record.storeId) &&
    nullableString(record.workspaceId) &&
    record.provider === 'local-bundle' &&
    typeof record.remoteRevision === 'string' &&
    record.rootKind === 'central-project' &&
    typeof record.targetProjectRoot === 'string' &&
    typeof record.targetMemoryRoot === 'string' &&
    validSyncDigest(record.stagingDigest) &&
    validSyncDigest(record.baseDigest) &&
    typeof record.expiresOn === 'string' &&
    Array.isArray(record.resources) &&
    record.resources.every(validStagedResource) &&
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
  const stagedProposal = JSON.parse(
    readBoundedRegularFile(join(dir, 'proposal.json'), {
      maxBytes: maximumSyncProposalBytes,
      subject: 'Sync staging proposal',
    }).content,
  ) as SyncProposal;
  if (
    stagedProposal.proposalId !== proposal.proposalId ||
    stagedProposal.bundleDigest !== proposal.bundleDigest ||
    stagedProposal.targetProjectRoot !== proposal.targetProjectRoot ||
    stagedProposal.stagingDigest !== proposal.stagingDigest
  ) {
    throw new Error('Sync staging proposal identity does not match the recomputed proposal');
  }
  const resourceRoot = join(dir, 'resources');
  const expected = proposal.resources.filter((resource) => resource.sourceDigest !== null);
  const discovered = existsSync(resourceRoot) ? discoverBackupFiles(resourceRoot) : [];
  const contents = new Map<string, string>();
  const diskResources: Array<{ path: string; sha256: string }> = [];
  for (const resource of expected) {
    const path = resolve(resourceRoot, ...resource.path.split('/'));
    assertSafePath(resourceRoot, path);
    const bytes = readBackupFile(path, 2 * 1024 * 1024, 'Sync staging resource');
    const digest = sha256Bytes(bytes);
    if (digest !== resource.sourceDigest) {
      throw new Error(`Sync staging digest mismatch: ${resource.path}`);
    }
    // BOM-stripped text for semantic use and memory writes; digests stay raw.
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

interface SyncPreImage {
  path: string;
  exists: boolean;
  sha256: string | null;
  mode: number;
}

/** Save exact pre-images (bytes and mode, or recorded absence) before apply. */
export function saveSyncPreImages(
  stateRoot: string,
  proposalId: string,
  targets: Array<{ relPath: string; targetPath: string }>,
): void {
  const dir = syncPreImageDir(stateRoot, proposalId);
  const fileRoot = join(dir, 'files');
  assertSafePath(syncStateRoot(stateRoot), dir);
  const manifest: SyncPreImage[] = [];
  for (const { relPath, targetPath } of targets) {
    if (!existsSync(targetPath)) {
      manifest.push({ path: relPath, exists: false, sha256: null, mode: 0o644 });
      continue;
    }
    const entry = lstatSync(targetPath);
    if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) {
      throw new Error(`Unsafe sync pre-image target: ${targetPath}`);
    }
    const { bytes, sha256 } = readSyncLocalDocument(targetPath);
    const path = resolve(fileRoot, ...relPath.split('/'));
    assertSafePath(fileRoot, path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
    chmodSync(path, entry.mode & 0o777);
    manifest.push({
      path: relPath,
      exists: true,
      sha256,
      mode: entry.mode & 0o777,
    });
  }
  atomicWrite(join(dir, 'pre-images.json'), `${JSON.stringify(manifest, null, 2)}\n`, 0o600);
}

/**
 * Preserve the exact pre-image of the per-project sync base before the first
 * base write of a proposal. Retries keep the original pre-image.
 */
export function saveSyncBasePreImage(
  stateRoot: string,
  proposalId: string,
  base: SyncBase | undefined,
): void {
  const dir = syncPreImageDir(stateRoot, proposalId);
  const path = join(dir, 'base.json');
  assertSafePath(syncStateRoot(stateRoot), path);
  if (existsSync(path)) return;
  atomicWrite(
    path,
    `${JSON.stringify({ exists: base !== undefined, base: base ?? null }, null, 2)}\n`,
    0o600,
  );
}
