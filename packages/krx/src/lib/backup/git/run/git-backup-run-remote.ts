import { cpSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readBoundedRegularFile } from '../../../filesystem/bounded-file.js';
import {
  type InspectedBackup,
  inspectProjectBackup,
  parsePortableMemoryRecord,
  parsePortableProfileRecord,
} from '../../bundle/backup-contract.js';
import {
  profileIdentityKey,
  recordIdentityKey,
  type SyncBaseEntry,
} from '../../sync/sync-contract.js';

export interface RemoteManifestSummary {
  bundleId: string;
  sourceDigest: string;
  bundleDigest: string;
  project: { projectId: string; displayName: string; remoteAliases: string[] };
}

export function remoteManifest(work: string): RemoteManifestSummary {
  const manifest = JSON.parse(
    readBoundedRegularFile(join(work, 'manifest.json'), {
      maxBytes: 1024 * 1024,
      subject: 'Remote backup manifest',
    }).content,
  ) as Record<string, unknown>;
  if (
    manifest.schemaVersion !== 2 ||
    manifest.scope !== 'project' ||
    typeof manifest.bundleId !== 'string' ||
    typeof manifest.sourceDigest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/.test(manifest.sourceDigest) ||
    typeof manifest.bundleDigest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/.test(manifest.bundleDigest)
  ) {
    throw new Error('Remote backup manifest is invalid');
  }
  const project = manifest.project as Record<string, unknown> | undefined;
  if (
    typeof project !== 'object' ||
    project === null ||
    typeof project.projectId !== 'string' ||
    typeof project.displayName !== 'string' ||
    !Array.isArray(project.remoteAliases) ||
    project.remoteAliases.some((alias) => typeof alias !== 'string')
  ) {
    throw new Error('Remote backup manifest is invalid');
  }
  return {
    bundleId: manifest.bundleId,
    sourceDigest: manifest.sourceDigest,
    bundleDigest: manifest.bundleDigest,
    project: {
      projectId: project.projectId,
      displayName: project.displayName,
      remoteAliases: [...project.remoteAliases],
    },
  };
}

export function remoteBundleIsValid(checkout: string, validation: string): boolean {
  try {
    const allowed = new Set(['.git', 'manifest.json', 'resources']);
    if (readdirSync(checkout).some((entry) => !allowed.has(entry))) return false;
    mkdirSync(validation, { recursive: true, mode: 0o700 });
    cpSync(join(checkout, 'manifest.json'), join(validation, 'manifest.json'));
    cpSync(join(checkout, 'resources'), join(validation, 'resources'), { recursive: true });
    inspectProjectBackup(validation);
    return true;
  } catch {
    return false;
  }
}

/** Published base entries derived from inspected portable records only. */
export function publicationEntriesFromInspected(
  inspected: InspectedBackup,
): Record<string, SyncBaseEntry> {
  const entries: Record<string, SyncBaseEntry> = {};
  for (const resource of inspected.resources) {
    if (resource.path.startsWith('records/')) {
      const record = parsePortableMemoryRecord(resource);
      const key = recordIdentityKey(record.namespace, record.memoryId);
      entries[key] = {
        key,
        kind: 'record',
        memoryId: record.memoryId,
        profileKey: null,
        namespace: record.namespace,
        typedIdentity: { type: record.type, kind: record.kind },
        contentDigest: record.contentDigest,
        parentContentDigest: record.parentContentDigest ?? null,
        resourcePath: resource.path,
      };
    } else if (resource.role === 'profile') {
      const profile = parsePortableProfileRecord(resource);
      const key = profileIdentityKey(profile.key);
      entries[key] = {
        key,
        kind: 'profile',
        memoryId: null,
        profileKey: profile.key,
        namespace: null,
        typedIdentity: null,
        contentDigest: profile.contentDigest,
        parentContentDigest: profile.parentContentDigest ?? null,
        resourcePath: resource.path,
      };
    }
  }
  return entries;
}
