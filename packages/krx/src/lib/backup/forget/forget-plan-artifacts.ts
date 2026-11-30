import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Runtime } from '../../../types.js';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { readProfileEntry } from '../../memory/profile/profile-store.js';
import { backupRegistryRoot } from '../../memory/project/project-registry-files.js';
import type { SqliteConnection } from '../../memory/storage/driver/contracts.js';
import type { MemoryNamespace } from '../../memory/storage/memory-identity.js';
import { readDocumentRow } from '../../memory/storage/storage-rows.js';
import { pendingStorageOperations } from '../../memory/storage/write/write-validated.js';
import { profileIdentityKey, recordIdentityKey, syncStateRoot } from '../sync/sync-contract.js';
import type { ForgetPlan, ForgetTarget, ForgetTargetRequest } from './forget-plan.js';

export type ForgetArtifacts = ForgetPlan['artifacts'];

export function emptyArtifacts(): ForgetArtifacts {
  return {
    dbRows: [],
    bodies: [],
    references: [],
    derived: [],
    staging: [],
    recovery: [],
    bundles: [],
    restoreJournals: [],
    syncBaseEntries: [],
  };
}

/** Enumerate target rows/profiles and their artifacts; record conflicts. */
export function enumerateTargets(
  db: SqliteConnection,
  memoryRoot: string,
  request: ForgetTargetRequest,
  scope: 'project' | 'global',
  namespace: MemoryNamespace | null,
  targets: ForgetTarget[],
  artifacts: ForgetArtifacts,
  conflicts: Array<{ path: string; reasonCode: string }>,
): void {
  for (const operation of pendingStorageOperations(db)) {
    artifacts.recovery.push(`storage_operations:${operation.operation_id} (${operation.phase})`);
    conflicts.push({
      path: `storage_operations/${operation.operation_id}`,
      reasonCode: 'recovery-required',
    });
  }
  for (const memoryId of request.memoryIds ?? []) {
    const row = readDocumentRow(db, memoryId);
    if (!row) {
      targets.push({
        kind: 'record',
        key: namespace ? recordIdentityKey(namespace, memoryId) : `record:${memoryId}`,
        memoryId,
        profileKey: null,
        namespace,
        contentDigest: null,
        bodyPath: null,
        found: false,
      });
      conflicts.push({ path: memoryId, reasonCode: 'target-not-found' });
      continue;
    }
    const rowNamespace = row.namespace as MemoryNamespace;
    targets.push({
      kind: 'record',
      key: recordIdentityKey(rowNamespace, memoryId),
      memoryId,
      profileKey: null,
      namespace: rowNamespace,
      contentDigest: row.content_digest,
      bodyPath: row.body_path,
      found: true,
    });
    enumerateRecordArtifacts(db, memoryRoot, memoryId, row.body_path, artifacts);
  }
  for (const key of request.profileKeys ?? []) {
    if (scope !== 'global') {
      conflicts.push({ path: key, reasonCode: 'profile-scope' });
      continue;
    }
    const entry = readProfileEntry(db, key);
    targets.push({
      kind: 'profile',
      key: profileIdentityKey(key),
      memoryId: null,
      profileKey: key,
      namespace: null,
      contentDigest: entry?.content_digest ?? null,
      bodyPath: null,
      found: entry !== undefined,
    });
    if (!entry) {
      conflicts.push({ path: key, reasonCode: 'target-not-found' });
      continue;
    }
    artifacts.dbRows.push(`profile_entries:${key}`);
    artifacts.derived.push(`core_entries:profile:${key}`);
  }
}

/** Enumerate the DB rows, references and derived artifacts of one record. */
function enumerateRecordArtifacts(
  db: SqliteConnection,
  memoryRoot: string,
  memoryId: string,
  bodyPath: string,
  artifacts: ForgetArtifacts,
): void {
  artifacts.dbRows.push(`memory_documents:${memoryId}`);
  artifacts.bodies.push(bodyPath);
  const sources = db
    .prepare('SELECT source_ref FROM memory_sources WHERE memory_id = ? LIMIT 512')
    .all(memoryId) as Array<{ source_ref: string }>;
  for (const source of sources) {
    artifacts.dbRows.push(`memory_sources:${memoryId}:${source.source_ref}`);
  }
  const links = db
    .prepare(
      'SELECT source_memory_id, target_memory_id, relation FROM memory_links WHERE source_memory_id = ? OR target_memory_id = ? LIMIT 512',
    )
    .all(memoryId, memoryId) as Array<{
    source_memory_id: string;
    target_memory_id: string;
    relation: string;
  }>;
  for (const link of links) {
    artifacts.references.push(
      `memory_links:${link.source_memory_id}->${link.target_memory_id}:${link.relation}`,
    );
  }
  const core = db
    .prepare('SELECT reference FROM core_entries WHERE memory_id = ? LIMIT 64')
    .all(memoryId) as Array<{ reference: string }>;
  for (const entry of core) artifacts.derived.push(`core_entries:${entry.reference}`);
  const claims = db
    .prepare('SELECT claim_id FROM handoff_claims WHERE memory_id = ? LIMIT 64')
    .all(memoryId) as Array<{ claim_id: string }>;
  for (const claim of claims) artifacts.references.push(`handoff_claims:${claim.claim_id}`);
  for (const dir of ['staging', 'recovery'] as const) {
    const path = join(memoryRoot, dir);
    if (!existsSync(path)) continue;
    for (const name of readdirSync(path).slice(0, 512)) {
      artifacts[dir].push(`${dir}/${name}`);
    }
  }
}

function boundedJsonFiles(directory: string, limit = 512): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .slice(0, limit)
    .map((name) => join(directory, name));
}

/** Enumerate local bundle/journal copies that carry a target identity. */
export function enumerateLocalCopies(
  runtime: Runtime,
  targetKeys: ReadonlySet<string>,
  artifacts: ForgetArtifacts,
): void {
  const stagingRoot = join(syncStateRoot(runtime.stateRoot), 'staging');
  if (existsSync(stagingRoot)) {
    for (const dir of readdirSync(stagingRoot).slice(0, 512)) {
      const proposalPath = join(stagingRoot, dir, 'proposal.json');
      if (!existsSync(proposalPath)) continue;
      try {
        const proposal = JSON.parse(
          readBoundedRegularFile(proposalPath, {
            maxBytes: 1024 * 1024,
            subject: 'Forget staging scan',
          }).content,
        ) as { records?: Array<{ key?: string }> };
        if ((proposal.records ?? []).some((record) => record.key && targetKeys.has(record.key))) {
          artifacts.bundles.push(`sync-staging:${dir}`);
        }
      } catch {
        artifacts.bundles.push(`sync-staging:${dir} (unreadable)`);
      }
    }
  }
  for (const journalPath of boundedJsonFiles(
    join(backupRegistryRoot(runtime.stateRoot), 'restores'),
  )) {
    try {
      const journal = JSON.parse(
        readBoundedRegularFile(journalPath, { maxBytes: 64 * 1024, subject: 'Forget journal scan' })
          .content,
      ) as { appliedKeys?: string[] };
      if ((journal.appliedKeys ?? []).some((key) => targetKeys.has(key))) {
        artifacts.restoreJournals.push(journalPath);
      }
    } catch {
      artifacts.restoreJournals.push(`${journalPath} (unreadable)`);
    }
  }
  const fetchRoot = join(backupRegistryRoot(runtime.stateRoot), 'fetches');
  if (existsSync(fetchRoot)) {
    for (const entry of readdirSync(fetchRoot).slice(0, 512)) {
      if (entry.startsWith('.')) continue;
      artifacts.bundles.push(`git-fetch-cache:${entry}`);
    }
  }
}

export const unerasableCopies = [
  'Git 远端历史与 devices/<deviceId>/main 分支：forget 不执行远端写入，历史提交中的副本无法由本命令清除。',
  '旧 checkout Memory 与旧 journal：不在当前中央 store 范围内，forget 不读取、不迁移、不删除。',
  '已导出的外部 bundle 与不可变备份副本：需要持有者自行删除，本命令只能披露。',
];
