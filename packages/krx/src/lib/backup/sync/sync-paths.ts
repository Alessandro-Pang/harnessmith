import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { backupRegistryRoot } from '../../memory/project/project-registry-files.js';
import { canonicalJsonString, sha256Text } from '../../memory/storage/canonical-json.js';
import type { MemoryNamespace } from '../../memory/storage/memory-identity.js';
import type { SyncBase, SyncBaseEntry } from './sync-contract.js';

/** Path, digest and stable-identity helpers for the schema 2 sync subdomain. */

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

export function syncJournalPath(stateRoot: string, proposalId: string): string {
  return join(syncStateRoot(stateRoot), 'journal', `${syncProposalHex(proposalId)}.json`);
}

/**
 * Per-scope base journal key. Project bases are keyed by projectId (the central
 * Memory root identity), so rebinding a new checkout/workspace to the same
 * project resolves the same base. The global base is a single device-local file.
 */
export function syncBasePath(
  stateRoot: string,
  scope: 'project' | 'global',
  projectId?: string,
): string {
  if (scope === 'global') return join(syncStateRoot(stateRoot), 'base', 'global.json');
  if (!projectId) throw new Error('Project sync base requires a projectId');
  const digest = createHash('sha256').update(projectId.normalize('NFC')).digest('hex');
  return join(syncStateRoot(stateRoot), 'base', `${digest}.json`);
}

export function syncStagingDigest(
  resources: ReadonlyArray<{ path: string; sha256: string }>,
): string {
  const identity = resources
    .map(({ path, sha256 }) => ({ path, sha256 }))
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return sha256Text(canonicalJsonString(identity));
}

export function syncBaseDigest(base: SyncBase | undefined): string {
  if (!base) return sha256Text(canonicalJsonString({ empty: true }));
  const summarize = (entries: Record<string, SyncBaseEntry>) =>
    Object.keys(entries)
      .sort()
      .map((key) => [key, entries[key]?.contentDigest, entries[key]?.parentContentDigest]);
  return sha256Text(
    canonicalJsonString({
      published: base.published ? summarize(base.published.entries) : null,
      applied: base.applied ? summarize(base.applied.entries) : null,
    }),
  );
}

/** Trusted base digests for one identity: published ∪ applied, never local-only. */
export function trustedBaseDigests(base: SyncBase | undefined, key: string): string[] {
  const digests = new Set<string>();
  const published = base?.published?.entries[key];
  if (published) digests.add(published.contentDigest);
  const applied = base?.applied?.entries[key];
  if (applied) digests.add(applied.contentDigest);
  return [...digests].sort();
}

export function recordIdentityKey(namespace: MemoryNamespace, memoryId: string): string {
  return `record:${namespace}:${memoryId}`;
}

export function profileIdentityKey(key: string): string {
  return `profile:${key}`;
}
