import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { atomicWrite } from '@kyrbis/shared/filesystem/atomic-write';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { backupRegistryRoot } from '../../memory/project/project-registry-files.js';
import { canonicalJsonFile, canonicalJsonString } from '../../memory/storage/canonical-json.js';
import type { MemoryNamespace } from '../../memory/storage/memory-identity.js';
import { validSyncDigest } from '../sync/sync-contract.js';
import type { ForgetPlan, ForgetTargetRequest } from './forget-plan.js';

/**
 * Durable forget journal schema 2: strictly validated, bounded, non-symlink.
 * It persists the normalized scope/request/targets at authorization time and
 * tracks per-target progress, so a real pending crash replay finishes exactly
 * the authorized cleanup and a committed replay never extends to a different
 * request/target set.
 */
export interface ForgetJournalTarget {
  key: string;
  kind: 'record' | 'profile';
  memoryId: string | null;
  profileKey: string | null;
  namespace: MemoryNamespace | null;
  contentDigest: string | null;
}

export interface ForgetJournal {
  schemaVersion: 2;
  proposalId: string;
  status: 'pending' | 'committed';
  scope: 'project' | 'global';
  projectId: string | null;
  targetMemoryRoot: string;
  request: { memoryIds: string[]; profileKeys: string[] };
  targets: ForgetJournalTarget[];
  forgottenKeys: string[];
  updatedAt: string;
}

export function normalizeForgetRequest(request: ForgetTargetRequest): {
  memoryIds: string[];
  profileKeys: string[];
} {
  return {
    memoryIds: [...new Set(request.memoryIds ?? [])].sort(),
    profileKeys: [...new Set(request.profileKeys ?? [])].sort(),
  };
}

export function journalTargetsFor(plan: ForgetPlan): ForgetJournalTarget[] {
  return plan.targets
    .map(({ key, kind, memoryId, profileKey, namespace, contentDigest }) => ({
      key,
      kind,
      memoryId,
      profileKey,
      namespace,
      contentDigest,
    }))
    .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
}

function forgetJournalPath(stateRoot: string, proposalId: string): string {
  if (!validSyncDigest(proposalId)) throw new Error('Invalid forget proposal ID');
  const hex = proposalId.slice('sha256:'.length);
  return join(backupRegistryRoot(stateRoot), 'forget', `${hex}.json`);
}

function validJournalTarget(value: unknown): value is ForgetJournalTarget {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.key === 'string' &&
    (record.kind === 'record' || record.kind === 'profile') &&
    (record.memoryId === null || typeof record.memoryId === 'string') &&
    (record.profileKey === null || typeof record.profileKey === 'string') &&
    (record.namespace === null || typeof record.namespace === 'string') &&
    (record.contentDigest === null || validSyncDigest(record.contentDigest))
  );
}

function validStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function validForgetJournal(value: unknown): value is ForgetJournal {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record.schemaVersion !== 2) {
    throw new UnsupportedSchemaError('Forget journal', record.schemaVersion, 2);
  }
  const request = record.request as Record<string, unknown> | undefined;
  return (
    validSyncDigest(record.proposalId) &&
    (record.status === 'pending' || record.status === 'committed') &&
    (record.scope === 'project' || record.scope === 'global') &&
    (record.projectId === null || typeof record.projectId === 'string') &&
    typeof record.targetMemoryRoot === 'string' &&
    typeof request === 'object' &&
    request !== null &&
    validStringArray(request.memoryIds) &&
    validStringArray(request.profileKeys) &&
    Array.isArray(record.targets) &&
    record.targets.every(validJournalTarget) &&
    validStringArray(record.forgottenKeys) &&
    typeof record.updatedAt === 'string'
  );
}

export function writeForgetJournal(stateRoot: string, journal: ForgetJournal): void {
  if (!validForgetJournal(journal)) throw new Error('Invalid forget journal');
  const path = forgetJournalPath(stateRoot, journal.proposalId);
  assertSafePath(backupRegistryRoot(stateRoot), path);
  atomicWrite(path, canonicalJsonFile(journal), 0o600);
}

export function readForgetJournal(
  stateRoot: string,
  proposalId: string,
): ForgetJournal | undefined {
  const path = forgetJournalPath(stateRoot, proposalId);
  if (!existsSync(path)) return undefined;
  const parsed: unknown = JSON.parse(
    readBoundedRegularFile(path, { maxBytes: 256 * 1024, subject: 'Forget journal' }).content,
  );
  if (!validForgetJournal(parsed) || parsed.proposalId !== proposalId) {
    throw new Error('Forget journal identity is invalid');
  }
  return parsed;
}

/**
 * Stable target identity used for replay matching. A record that was already
 * deleted replans as found=false without its row namespace, so its plan key can
 * differ from the canonical journal key; the durable identity (kind + memoryId /
 * profileKey) is what authorization binds. Namespace drift on a still-present
 * target is caught separately by the per-target key authorization check.
 */
export function targetIdentity(target: {
  kind: 'record' | 'profile';
  memoryId: string | null;
  profileKey: string | null;
}): string {
  return target.kind === 'record' ? `record:${target.memoryId}` : `profile:${target.profileKey}`;
}

/** Replay identity: the journal must describe exactly this scope/request/target set. */
export function journalIdentityMatches(
  journal: ForgetJournal,
  plan: ForgetPlan,
  request: ForgetTargetRequest,
): boolean {
  const normalized = normalizeForgetRequest(request);
  const planIdentities = plan.targets.map(targetIdentity).sort();
  const journalIdentities = journal.targets.map(targetIdentity).sort();
  return (
    journal.scope === plan.scope &&
    journal.projectId === plan.projectId &&
    journal.targetMemoryRoot === plan.targetMemoryRoot &&
    canonicalJsonString(journal.request) === canonicalJsonString(normalized) &&
    canonicalJsonString(journalIdentities) === canonicalJsonString(planIdentities)
  );
}
