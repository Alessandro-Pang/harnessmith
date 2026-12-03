import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readProfileEntry } from '../../memory/profile/profile-store.js';
import type { SqliteConnection } from '../../memory/storage/driver/contracts.js';
import type { MemoryNamespace } from '../../memory/storage/memory-identity.js';
import { readDocumentRow } from '../../memory/storage/storage-rows.js';
import { pendingStorageOperations } from '../../memory/storage/write/write-validated.js';
import { profileIdentityKey, recordIdentityKey } from '../sync/sync-contract.js';
import type { ForgetPlan, ForgetTarget, ForgetTargetRequest } from './forget-plan.js';

export { enumerateLocalCopies } from './forget-plan-copies.js';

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
    enumerateRecordArtifacts(db, memoryRoot, memoryId, row.body_path, artifacts, conflicts);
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
  conflicts: Array<{ path: string; reasonCode: string }>,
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
    const names = readdirSync(path);
    // A truncated directory scan cannot prove zero residue: block, never skip.
    if (names.length > 512) {
      conflicts.push({ path: dir, reasonCode: 'recovery-required' });
    }
    for (const name of names.slice(0, 512)) {
      artifacts[dir].push(`${dir}/${name}`);
    }
  }
}

export const unerasableCopies = [
  'Git 远端历史与 devices/<deviceId>/main 分支：forget 不执行远端写入，历史提交中的副本无法由本命令清除。',
  '旧 checkout Memory 与旧 journal：不在当前中央 store 范围内，forget 不读取、不迁移、不删除。',
  '已导出的外部 bundle 与不可变备份副本：需要持有者自行删除，本命令只能披露。',
  '低熵正文的 digest 字典匹配风险：经授权 tombstone 仍保留 contentDigest，短正文或可枚举内容（低熵）可被候选正文逐条哈希后与 digest 字典匹配还原；digest 本身不可逆，但无法防住穷举，敏感短内容应视为可能泄露。',
];
