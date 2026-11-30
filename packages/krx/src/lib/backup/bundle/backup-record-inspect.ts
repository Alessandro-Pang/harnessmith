import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import backupDeletionControlsSchema from '../../../../../../template/skills/krx-harness/assets/schemas/backup-deletion-controls.schema.json' with {
  type: 'json',
};
import memoryProfileRecordSchema from '../../../../../../template/skills/krx-harness/assets/schemas/memory-profile-record.schema.json' with {
  type: 'json',
};
import memoryRecordSchema from '../../../../../../template/skills/krx-harness/assets/schemas/memory-record.schema.json' with {
  type: 'json',
};
import { isRegisteredDimension } from '../../memory/profile/dimension-registry.js';
import { canonicalJsonFile } from '../../memory/storage/canonical-json.js';
import {
  documentContentDigest,
  normalizeBody,
  parseBodyDocument,
  profileContentDigest,
} from '../../memory/storage/memory-digest.js';
import {
  assertMemoryId,
  assertMemoryNamespace,
  documentBodyPath,
  type MemoryNamespace,
  namespaceId,
} from '../../memory/storage/memory-identity.js';
import { assertMatchesSchema, compileJsonSchema } from '../../schema/assert-json-schema.js';
import type {
  BackupResourceContent,
  DeletionControlsFile,
  PortableMemoryRecord,
  PortableProfileRecord,
  ProjectBackupManifest,
} from './backup-contract.js';
import {
  assertCanonicalProfileControls,
  canonicalDeletionControls,
  closedTaskHistoryPattern,
  deletionControlDigest,
  deletionControlsPath,
  profilePattern,
  recordBodyPattern,
  recordContentClass,
  recordMetadataPattern,
  validateTransferBriefResource,
} from './backup-paths.js';

const memoryRecordValidator = compileJsonSchema(memoryRecordSchema);
const profileRecordValidator = compileJsonSchema(memoryProfileRecordSchema);
const deletionControlsValidator = compileJsonSchema(backupDeletionControlsSchema);

function assertRecordNamespaceScope(
  namespace: MemoryNamespace,
  manifest: ProjectBackupManifest,
  path: string,
): void {
  if (manifest.scope === 'project') {
    if (namespace !== `project:${manifest.project?.projectId}`) {
      throw new Error(`Backup record namespace is outside the project scope: ${path}`);
    }
    return;
  }
  if (namespace !== 'global' && namespace !== 'global:shared') {
    throw new Error(`Backup record namespace is outside the global scope: ${path}`);
  }
}

/** Parse and fully validate one portable metadata JSON resource. */
export function parsePortableMemoryRecord(resource: BackupResourceContent): PortableMemoryRecord {
  const match = recordMetadataPattern.exec(resource.path);
  if (!match) throw new Error(`Invalid portable record path: ${resource.path}`);
  const parsed: unknown = JSON.parse(resource.content);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`Portable record must be a JSON object: ${resource.path}`);
  }
  const candidate = parsed as Record<string, unknown>;
  if (candidate.schemaVersion !== 2) {
    throw new UnsupportedSchemaError('Memory portable record', candidate.schemaVersion, 2);
  }
  if (resource.content !== canonicalJsonFile(parsed)) {
    throw new Error(`Portable record is not canonical JSON: ${resource.path}`);
  }
  assertMatchesSchema('Memory schema 2 record', memoryRecordValidator, parsed);
  const record = parsed as unknown as PortableMemoryRecord;
  assertMemoryNamespace(record.namespace);
  if (namespaceId(record.namespace) !== match[1] || record.memoryId !== match[2]) {
    throw new Error(`Portable record identity does not match its path: ${resource.path}`);
  }
  if (record.bodyPath !== documentBodyPath(record.namespace, record.memoryId)) {
    throw new Error(`Portable record bodyPath is not canonical: ${resource.path}`);
  }
  return record;
}

/** Parse and fully validate one portable profile JSON resource. */
export function parsePortableProfileRecord(resource: BackupResourceContent): PortableProfileRecord {
  const match = profilePattern.exec(resource.path);
  if (!match) throw new Error(`Invalid portable profile path: ${resource.path}`);
  const parsed: unknown = JSON.parse(resource.content);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`Portable profile must be a JSON object: ${resource.path}`);
  }
  const candidate = parsed as Record<string, unknown>;
  if (candidate.schemaVersion !== 2) {
    throw new UnsupportedSchemaError('Memory portable profile', candidate.schemaVersion, 2);
  }
  if (resource.content !== canonicalJsonFile(parsed)) {
    throw new Error(`Portable profile is not canonical JSON: ${resource.path}`);
  }
  assertMatchesSchema('Memory schema 2 profile record', profileRecordValidator, parsed);
  const record = parsed as unknown as PortableProfileRecord;
  if (record.key !== match[1] || !isRegisteredDimension(record.key)) {
    throw new Error(`Portable profile key does not match its path: ${resource.path}`);
  }
  return record;
}

/** Parse and fully validate the deletion-controls file. */
export function parseDeletionControls(resource: BackupResourceContent): DeletionControlsFile {
  if (resource.path !== deletionControlsPath) {
    throw new Error(`Invalid deletion controls path: ${resource.path}`);
  }
  const parsed: unknown = JSON.parse(resource.content);
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Deletion controls must be a JSON object');
  }
  const candidate = parsed as Record<string, unknown>;
  if (candidate.schemaVersion !== 2) {
    throw new UnsupportedSchemaError('Backup deletion controls', candidate.schemaVersion, 2);
  }
  if (resource.content !== canonicalJsonFile(parsed)) {
    throw new Error('Deletion controls are not canonical JSON');
  }
  assertMatchesSchema('Backup deletion controls', deletionControlsValidator, parsed);
  const file = parsed as unknown as DeletionControlsFile;
  if (deletionControlDigest(file) !== file.controlDigest) {
    throw new Error('Deletion control digest mismatch');
  }
  const sorted = canonicalDeletionControls(file.controls);
  if (JSON.stringify(sorted) !== JSON.stringify(file.controls)) {
    throw new Error('Deletion controls are not canonically ordered');
  }
  const seen = new Set<string>();
  for (const control of file.controls) {
    assertMemoryNamespace(control.namespace);
    assertMemoryId(control.memoryId);
    const key = `${control.namespace}|${control.memoryId}`;
    if (seen.has(key)) throw new Error(`Duplicate deletion control identity: ${key}`);
    seen.add(key);
  }
  assertCanonicalProfileControls(file.profileControls ?? []);
  return file;
}

function validateRecordPair(
  manifest: ProjectBackupManifest,
  metadataResource: BackupResourceContent,
  bodyResource: BackupResourceContent,
): void {
  if (bodyResource.role !== metadataResource.role) {
    throw new Error(`Backup record pair roles differ: ${metadataResource.path}`);
  }
  const record = parsePortableMemoryRecord(metadataResource);
  assertRecordNamespaceScope(record.namespace, manifest, metadataResource.path);
  if (recordContentClass(record) !== metadataResource.role) {
    throw new Error(
      `Backup record content class does not match its role: ${metadataResource.path}`,
    );
  }
  const parsedBody = parseBodyDocument(bodyResource.content, `Backup body ${bodyResource.path}`);
  if (parsedBody.memoryId !== record.memoryId) {
    throw new Error(`Backup body identity does not match its metadata: ${bodyResource.path}`);
  }
  const expectedDigest = documentContentDigest({ ...record, revision: 0 }, parsedBody.body);
  if (expectedDigest !== record.contentDigest) {
    throw new Error(`Backup record content digest mismatch: ${metadataResource.path}`);
  }
  if (normalizeBody(parsedBody.body) !== parsedBody.body) {
    throw new Error(`Backup body is not normalized: ${bodyResource.path}`);
  }
}

/** Validate record pairs, profiles, controls and transfer briefs in a bundle. */
export function validateBundleRecords(
  manifest: ProjectBackupManifest,
  resources: BackupResourceContent[],
): void {
  const metadataByPair = new Map<string, BackupResourceContent>();
  const bodyByPair = new Map<string, BackupResourceContent>();
  for (const resource of resources) {
    const metadataMatch = recordMetadataPattern.exec(resource.path);
    if (metadataMatch) {
      metadataByPair.set(`${metadataMatch[1]}/${metadataMatch[2]}`, resource);
      continue;
    }
    const bodyMatch = recordBodyPattern.exec(resource.path);
    if (bodyMatch) {
      bodyByPair.set(`${bodyMatch[1]}/${bodyMatch[2]}`, resource);
      continue;
    }
    if (resource.role === 'profile') {
      const profile = parsePortableProfileRecord(resource);
      if (profileContentDigest({ ...profile, revision: 0 }) !== profile.contentDigest) {
        throw new Error(`Portable profile digest mismatch: ${resource.path}`);
      }
      if (manifest.scope !== 'global') {
        throw new Error('Profile records only belong to a global bundle');
      }
      continue;
    }
    if (resource.role === 'deletion-controls') {
      const file = parseDeletionControls(resource);
      for (const control of file.controls) {
        assertRecordNamespaceScope(control.namespace, manifest, resource.path);
      }
      continue;
    }
    if (resource.role === 'transfer-brief' || closedTaskHistoryPattern.test(resource.path)) {
      validateTransferBriefResource(resource);
    }
  }
  if (metadataByPair.size !== bodyByPair.size) {
    throw new Error('Backup record pairs are incomplete: metadata/body count mismatch');
  }
  for (const [pair, metadataResource] of metadataByPair) {
    const bodyResource = bodyByPair.get(pair);
    if (!bodyResource) {
      throw new Error(`Backup record pair is missing its body: ${metadataResource.path}`);
    }
    validateRecordPair(manifest, metadataResource, bodyResource);
  }
  for (const pair of bodyByPair.keys()) {
    if (!metadataByPair.has(pair)) {
      throw new Error(`Backup record pair is missing its metadata: content/${pair}.md`);
    }
  }
  if (resources.filter((resource) => resource.role === 'deletion-controls').length > 1) {
    throw new Error('Backup must contain at most one deletion-controls file');
  }
}
