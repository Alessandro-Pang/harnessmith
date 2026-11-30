import { createHash } from 'node:crypto';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { isPortablePathComponent } from '../../contract/portable-path-component.js';
import { isRegisteredDimension } from '../../memory/profile/dimension-registry.js';
import { canonicalJsonString, sha256Text } from '../../memory/storage/canonical-json.js';
import type {
  MemoryDocumentKind,
  MemoryDocumentStatus,
} from '../../memory/storage/memory-digest.js';
import {
  assertMemoryId,
  assertMemoryNamespace,
  documentBodyPath,
  type MemoryNamespace,
  namespaceId,
} from '../../memory/storage/memory-identity.js';
import type {
  BackupContentClass,
  BackupResource,
  BackupResourceContent,
  DeletionControlEntry,
  DeletionControlsFile,
  ProfileDeletionControlEntry,
  ProjectBackupManifest,
} from './backup-contract.js';

/** Portable resource paths, patterns, content classes and bundle digests. */

export const deletionControlsPath = 'control/deletions.json';

export const recordMetadataPattern = /^records\/([a-z0-9_-]+)\/(mem_[a-f0-9]{32})\.json$/;
export const recordBodyPattern = /^content\/([a-z0-9_-]+)\/(mem_[a-f0-9]{32})\.md$/;
export const profilePattern = /^profiles\/([a-z0-9][a-z0-9.-]*)\.json$/;
export const closedTaskHistoryPattern = /^_archive\/\d{4}\/\d{2}\/closed-tasks\/[^/]+\.json$/;

export function sha256Bytes(content: Buffer): string {
  return `sha256:${createHash('sha256').update(content).digest('hex')}`;
}

export function recordMetadataPath(namespace: MemoryNamespace, memoryId: string): string {
  assertMemoryNamespace(namespace);
  assertMemoryId(memoryId);
  return `records/${namespaceId(namespace)}/${memoryId}.json`;
}

export function recordBodyResourcePath(namespace: MemoryNamespace, memoryId: string): string {
  return documentBodyPath(namespace, memoryId);
}

export function profileResourcePath(key: string): string {
  if (!isRegisteredDimension(key)) throw new Error(`Unregistered profile dimension: ${key}`);
  return `profiles/${key}.json`;
}

export function backupSourceDigest(resources: BackupResource[]): string {
  const identity = resources
    .map(({ path, role, sha256 }) => ({ path, role, sha256 }))
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return sha256Text(canonicalJsonString(identity));
}

export function backupBundleDigest(manifest: ProjectBackupManifest): string {
  const { bundleDigest: _self, ...shared } = manifest;
  return sha256Text(canonicalJsonString(shared));
}

/** controlDigest excludes itself, mirroring the contentDigest self-exclusion rule. */
export function deletionControlDigest(
  file: Omit<DeletionControlsFile, 'controlDigest'> & { controlDigest?: string },
): string {
  const { controlDigest: _self, ...shared } = file;
  return sha256Text(canonicalJsonString(shared));
}

export function canonicalDeletionControls(
  controls: readonly DeletionControlEntry[],
): DeletionControlEntry[] {
  return [...controls].sort(
    (left, right) =>
      left.namespace.localeCompare(right.namespace) || left.memoryId.localeCompare(right.memoryId),
  );
}

export function canonicalProfileDeletionControls(
  controls: readonly ProfileDeletionControlEntry[],
): ProfileDeletionControlEntry[] {
  return [...controls].sort((left, right) => left.key.localeCompare(right.key));
}

/** Canonical order, safe dimension keys and unique identities fail closed. */
export function assertCanonicalProfileControls(
  controls: readonly ProfileDeletionControlEntry[],
): void {
  const sorted = canonicalProfileDeletionControls(controls);
  if (JSON.stringify(sorted) !== JSON.stringify(controls)) {
    throw new Error('Profile deletion controls are not canonically ordered');
  }
  const seen = new Set<string>();
  for (const control of controls) {
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(control.key)) {
      throw new Error(`Invalid profile deletion control key: ${control.key}`);
    }
    if (seen.has(control.key)) {
      throw new Error(`Duplicate profile deletion control identity: ${control.key}`);
    }
    seen.add(control.key);
  }
}

/** Content class of a portable record, derived only from kind + status. */
export function recordContentClass(record: {
  kind: MemoryDocumentKind;
  status: MemoryDocumentStatus;
}): BackupContentClass {
  if (record.kind === 'distilled') {
    return record.status === 'complete' ||
      record.status === 'superseded' ||
      record.status === 'archived'
      ? 'closed-history'
      : 'durable';
  }
  return 'sensitive-history';
}

export function portableResourcePath(path: string): void {
  if (path.includes('\\') || path.startsWith('/') || path !== path.normalize('NFC')) {
    throw new Error(`Invalid backup resource path: ${path}`);
  }
  for (const component of path.split('/')) {
    if (!isPortablePathComponent(component))
      throw new Error(`Invalid backup resource path: ${path}`);
  }
}

export function resourceRoleMatches(path: string, role: BackupContentClass): boolean {
  if (role === 'deletion-controls') return path === deletionControlsPath;
  if (role === 'profile') return profilePattern.test(path);
  if (role === 'transfer-brief') return path.startsWith('transfer/') && path.endsWith('.json');
  if (role === 'closed-history') {
    return (
      recordMetadataPattern.test(path) ||
      recordBodyPattern.test(path) ||
      closedTaskHistoryPattern.test(path)
    );
  }
  // Sensitive history travels only as schema 2 metadata/body record pairs.
  // Raw legacy Markdown history files are rejected fail-closed.
  return recordMetadataPattern.test(path) || recordBodyPattern.test(path);
}

export function validateTransferBriefResource(resource: BackupResourceContent): void {
  const parsed: unknown = JSON.parse(resource.content);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`Backup transfer brief must be a JSON object: ${resource.path}`);
  }
  const brief = parsed as Record<string, unknown>;
  if (brief.format === 'kyrbis-task-transfer' || brief.format === 'kyrbis-closed-task-history') {
    if (brief.schemaVersion !== 2) {
      throw new UnsupportedSchemaError('Task transfer brief', brief.schemaVersion, 2);
    }
    return;
  }
  if (brief.format === 'kyrbis-handoff-transfer') {
    if (brief.schemaVersion !== 1) {
      throw new UnsupportedSchemaError('Handoff transfer brief', brief.schemaVersion, 1);
    }
    return;
  }
  throw new Error(`Unknown backup transfer brief format: ${resource.path}`);
}
