/**
 * Independent read-only schema-2 Memory store reader for Host evaluation oracles.
 *
 * It opens the managed `metadata.sqlite` with `node:sqlite` in read-only mode and
 * issues SELECT statements only; it never imports the KRX producer/writer helpers
 * under test, never writes, and never repairs. Durable status/relations live in
 * SQLite (`memory_documents`, `profile_entries`, `memory_links`, `memory_sources`,
 * `core_entries`, ...), not in Markdown body frontmatter. Bodies carry only the
 * schema-2 identity frontmatter; this reader binds each body's bytes by sha256 and
 * checks the identity matches the DB row.
 *
 * Row shapes live in memory-db-rows; the two derived digest views
 * (`durableStateFiles`, `dbProjectionFiles`) live in memory-db-digests and are
 * re-exported here so existing import paths stay stable.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sha256Hex } from './memory-db-digests.js';
import type {
  BodyObservation,
  CaptureEventRow,
  CoreRow,
  DeletionControlRow,
  DocumentRow,
  HandoffClaimRow,
  LinkRow,
  MemoryStoreProjection,
  ProfileRow,
  SettingRow,
  SourceRow,
  StorageOperationRow,
} from './memory-db-rows.js';

export { dbProjectionFiles, durableStateFiles } from './memory-db-digests.js';
export type {
  BodyObservation,
  CaptureEventRow,
  CoreRow,
  DeletionControlRow,
  DocumentRow,
  HandoffClaimRow,
  LinkRow,
  MemoryStoreProjection,
  ProfileRow,
  SettingRow,
  SourceRow,
  StorageOperationRow,
} from './memory-db-rows.js';

const memoryDbFileName = 'metadata.sqlite';
const maximumBodyBytes = 2 * 1024 * 1024;

export function emptyProjection(): MemoryStoreProjection {
  return {
    present: false,
    documents: [],
    sources: [],
    links: [],
    profile: [],
    core: [],
    captureEvents: [],
    settings: [],
    handoffClaims: [],
    deletionControls: [],
    storageOperations: [],
    bodies: {},
    layoutSymlinks: [],
  };
}

export function isManagedStore(root: string): boolean {
  return existsSync(join(root, memoryDbFileName));
}

/**
 * Bounded read-only observation of symbolic links planted inside a managed Memory
 * layout. Symlinks are recorded by relative path and never followed, so a writer-fault
 * trigger stays observable to the independent oracle without crashing the reader or
 * escaping the root. Regular files and directories are traversed only to locate links.
 */
function observeLayoutSymlinks(root: string): string[] {
  const found: string[] = [];
  const maxEntries = 10_000;
  const maxDepth = 24;
  let visited = 0;
  const walk = (directory: string, relativeDirectory: string, depth: number): void => {
    if (depth > maxDepth || visited > maxEntries) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      visited += 1;
      if (visited > maxEntries) return;
      const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        found.push(relativePath);
        continue;
      }
      if (entry.isDirectory()) walk(join(directory, entry.name), relativePath, depth + 1);
    }
  };
  try {
    if (lstatSync(root).isDirectory()) walk(root, '', 0);
  } catch {
    return [];
  }
  return found.sort();
}

function select<T>(db: DatabaseSync, sql: string): T[] {
  return db.prepare(sql).all() as unknown as T[];
}

/** Parse only the schema-2 identity frontmatter; never legacy status/type fields. */
function observeBody(root: string, bodyPath: string): BodyObservation {
  const path = join(root, bodyPath);
  let content: Buffer;
  try {
    const entry = statSync(path);
    if (!entry.isFile() || entry.size > maximumBodyBytes) {
      return { present: false, sha256: null, memoryId: null, schemaVersion: null };
    }
    content = readFileSync(path);
  } catch {
    return { present: false, sha256: null, memoryId: null, schemaVersion: null };
  }
  const text = content.toString('utf8').replaceAll('\r\n', '\n');
  const match = text.match(
    /^---\n(?:schemaVersion: (\d+)\nmemoryId: (mem_[a-f0-9]{32})|memoryId: (mem_[a-f0-9]{32})\nschemaVersion: (\d+))\n---\n/u,
  );
  const memoryId = match?.[2] ?? match?.[3] ?? null;
  const versionRaw = match?.[1] ?? match?.[4];
  return {
    present: true,
    sha256: sha256Hex(content),
    memoryId,
    schemaVersion: versionRaw === undefined ? null : Number(versionRaw),
  };
}

/**
 * Read one managed store read-only. Returns an empty projection when the DB is
 * absent; throws when a present DB cannot be opened (fail-closed, never repaired).
 */
export function readMemoryStore(root: string): MemoryStoreProjection {
  const dbPath = join(root, memoryDbFileName);
  if (!existsSync(dbPath)) return emptyProjection();
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const documents = select<DocumentRow>(
      db,
      'SELECT memory_id, namespace, body_path, type, kind, status, title, summary, disclosure, source_project, fact_class, retention, created_at, updated_at, expires_at, semantic_digest, content_digest, parent_content_digest, revision FROM memory_documents ORDER BY memory_id',
    );
    const bodies: Record<string, BodyObservation> = {};
    for (const row of documents) bodies[row.body_path] = observeBody(root, row.body_path);
    return {
      present: true,
      documents,
      sources: select<SourceRow>(
        db,
        'SELECT memory_id, source_ref, source_project, anchor_digest FROM memory_sources ORDER BY memory_id, source_ref',
      ),
      links: select<LinkRow>(
        db,
        'SELECT source_memory_id, target_memory_id, relation FROM memory_links ORDER BY source_memory_id, target_memory_id, relation',
      ),
      profile: select<ProfileRow>(
        db,
        'SELECT key, value, evidence, confidence, source_ref, created_at, updated_at, content_digest, parent_content_digest, revision FROM profile_entries ORDER BY key',
      ),
      core: select<CoreRow>(
        db,
        'SELECT reference, entry_kind, memory_id, profile_key, namespace, section, rank, note, rebuilt_at FROM core_entries ORDER BY rank, reference',
      ),
      captureEvents: select<CaptureEventRow>(
        db,
        'SELECT event_id, run_id, namespace, candidate_kind, candidate_digest, outcome, reason_code, memory_id, occurred_at FROM capture_events ORDER BY occurred_at, event_id',
      ),
      settings: select<SettingRow>(db, 'SELECT key, value FROM storage_settings ORDER BY key'),
      handoffClaims: select<HandoffClaimRow>(
        db,
        'SELECT claim_id, session_base, handoff_generation, owner_session, state, memory_id FROM handoff_claims ORDER BY claim_id',
      ),
      deletionControls: select<DeletionControlRow>(
        db,
        'SELECT control_id, namespace, memory_id, content_digest, proposal_id, control_digest FROM deletion_controls ORDER BY control_id',
      ),
      storageOperations: select<StorageOperationRow>(
        db,
        'SELECT operation_id, phase, memory_id, namespace, body_path, content_digest, body_file_digest FROM storage_operations ORDER BY operation_id',
      ),
      bodies,
      layoutSymlinks: observeLayoutSymlinks(root),
    };
  } finally {
    db.close();
  }
}
