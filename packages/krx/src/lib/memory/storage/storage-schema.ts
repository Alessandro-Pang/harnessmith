import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import type { SqliteConnection } from './driver/contracts.js';
import { memorySchemaVersion } from './memory-identity.js';

/**
 * Schema 2 SQLite contract (design §3.3.2). `PRAGMA user_version` is the only
 * DB schema version; unsupported versions fail closed with no migration,
 * dual-read or automatic repair. Every table below has a real schema and is
 * covered by `memory check` integrity validation, including tables whose
 * typed consumers (sync deletion controls, handoff claims) land in later WPs.
 */
const storageSchemaStatements = [
  `CREATE TABLE memory_documents (
    memory_id TEXT PRIMARY KEY NOT NULL,
    namespace TEXT NOT NULL,
    body_path TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL CHECK (type IN ('input','finding','experience','handoff','working','episode')),
    kind TEXT NOT NULL CHECK (kind IN ('input','episode','working','distilled')),
    status TEXT NOT NULL CHECK (status IN ('active','blocked','proposed','complete','superseded','archived')),
    title TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    disclosure TEXT NOT NULL CHECK (disclosure IN ('project','shared','deny')),
    relevance_paths TEXT NOT NULL DEFAULT '[]',
    relevance_workstreams TEXT NOT NULL DEFAULT '[]',
    relevance_sessions TEXT NOT NULL DEFAULT '[]',
    source_project TEXT,
    fact_class TEXT,
    retention TEXT CHECK (retention IN ('workstream','durable')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    expires_at TEXT,
    semantic_digest TEXT NOT NULL,
    content_digest TEXT NOT NULL,
    parent_content_digest TEXT,
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
    UNIQUE (namespace, kind, memory_id)
  )`,
  `CREATE INDEX idx_documents_namespace_status
    ON memory_documents(namespace, status, updated_at DESC, memory_id)`,
  `CREATE INDEX idx_documents_kind ON memory_documents(kind)`,
  `CREATE INDEX idx_documents_disclosure ON memory_documents(disclosure)`,
  `CREATE INDEX idx_documents_semantic ON memory_documents(semantic_digest)`,
  `CREATE TABLE memory_sources (
    memory_id TEXT NOT NULL REFERENCES memory_documents(memory_id) ON DELETE CASCADE,
    source_ref TEXT NOT NULL,
    source_project TEXT,
    anchor_digest TEXT,
    PRIMARY KEY (memory_id, source_ref)
  )`,
  `CREATE TABLE memory_links (
    source_memory_id TEXT NOT NULL REFERENCES memory_documents(memory_id) ON DELETE CASCADE,
    target_memory_id TEXT NOT NULL REFERENCES memory_documents(memory_id) ON DELETE CASCADE,
    relation TEXT NOT NULL CHECK (relation IN ('derived-from','supersedes','superseded-by')),
    PRIMARY KEY (source_memory_id, target_memory_id, relation),
    CHECK (source_memory_id <> target_memory_id)
  )`,
  `CREATE TABLE profile_entries (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL,
    evidence TEXT NOT NULL CHECK (evidence IN ('explicit','observed','inferred')),
    confidence TEXT NOT NULL CHECK (confidence IN ('high','medium','low')),
    source_ref TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    content_digest TEXT NOT NULL,
    parent_content_digest TEXT,
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)
  )`,
  `CREATE TABLE core_entries (
    reference TEXT PRIMARY KEY NOT NULL,
    entry_kind TEXT NOT NULL CHECK (entry_kind IN ('document','profile')),
    memory_id TEXT REFERENCES memory_documents(memory_id) ON DELETE CASCADE,
    profile_key TEXT,
    namespace TEXT NOT NULL,
    section TEXT NOT NULL,
    rank INTEGER NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    rebuilt_at TEXT NOT NULL,
    CHECK (
      (entry_kind = 'document' AND memory_id IS NOT NULL AND profile_key IS NULL)
      OR (entry_kind = 'profile' AND profile_key IS NOT NULL AND memory_id IS NULL)
    )
  )`,
  `CREATE INDEX idx_core_namespace_rank ON core_entries(namespace, rank, memory_id)`,
  `CREATE TABLE capture_events (
    event_id TEXT PRIMARY KEY NOT NULL,
    run_id TEXT NOT NULL,
    namespace TEXT,
    candidate_kind TEXT,
    candidate_digest TEXT,
    outcome TEXT NOT NULL CHECK (outcome IN ('discovered','written','proposed','skipped','failed','unchanged')),
    reason_code TEXT NOT NULL,
    memory_id TEXT,
    occurred_at TEXT NOT NULL
  )`,
  `CREATE INDEX idx_capture_run ON capture_events(run_id)`,
  `CREATE INDEX idx_capture_outcome ON capture_events(outcome, occurred_at)`,
  `CREATE TABLE deletion_controls (
    control_id TEXT PRIMARY KEY NOT NULL,
    namespace TEXT NOT NULL,
    memory_id TEXT NOT NULL,
    typed_identity TEXT NOT NULL,
    parent_content_digest TEXT,
    content_digest TEXT NOT NULL,
    deleted_at TEXT NOT NULL,
    proposal_id TEXT NOT NULL,
    control_digest TEXT NOT NULL,
    UNIQUE (namespace, memory_id)
  )`,
  `CREATE TABLE handoff_claims (
    claim_id TEXT PRIMARY KEY NOT NULL,
    session_base TEXT NOT NULL,
    handoff_generation INTEGER NOT NULL CHECK (handoff_generation >= 1),
    owner_session TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('offered','accepted','acknowledged','released')),
    memory_id TEXT REFERENCES memory_documents(memory_id) ON DELETE SET NULL,
    accepted_at TEXT,
    acknowledged_at TEXT,
    released_at TEXT,
    UNIQUE (session_base, handoff_generation)
  )`,
  `CREATE TABLE storage_operations (
    operation_id TEXT PRIMARY KEY NOT NULL,
    phase TEXT NOT NULL CHECK (phase IN ('prepared','body-replaced','metadata-committed','committed','rolled-back')),
    memory_id TEXT NOT NULL,
    namespace TEXT NOT NULL,
    body_path TEXT NOT NULL,
    staging_path TEXT NOT NULL,
    preimage_path TEXT,
    preimage_existed INTEGER NOT NULL CHECK (preimage_existed IN (0, 1)),
    content_digest TEXT NOT NULL,
    body_file_digest TEXT NOT NULL,
    expected_revision INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE storage_settings (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
  )`,
] as const;

/** Table → column contract used by the read-only schema check. */
const storageSchemaColumns: Readonly<Record<string, readonly string[]>> = {
  memory_documents: [
    'memory_id',
    'namespace',
    'body_path',
    'type',
    'kind',
    'status',
    'title',
    'summary',
    'disclosure',
    'relevance_paths',
    'relevance_workstreams',
    'relevance_sessions',
    'source_project',
    'fact_class',
    'retention',
    'created_at',
    'updated_at',
    'expires_at',
    'semantic_digest',
    'content_digest',
    'parent_content_digest',
    'revision',
  ],
  memory_sources: ['memory_id', 'source_ref', 'source_project', 'anchor_digest'],
  memory_links: ['source_memory_id', 'target_memory_id', 'relation'],
  profile_entries: [
    'key',
    'value',
    'evidence',
    'confidence',
    'source_ref',
    'created_at',
    'updated_at',
    'content_digest',
    'parent_content_digest',
    'revision',
  ],
  core_entries: [
    'reference',
    'entry_kind',
    'memory_id',
    'profile_key',
    'namespace',
    'section',
    'rank',
    'note',
    'rebuilt_at',
  ],
  capture_events: [
    'event_id',
    'run_id',
    'namespace',
    'candidate_kind',
    'candidate_digest',
    'outcome',
    'reason_code',
    'memory_id',
    'occurred_at',
  ],
  deletion_controls: [
    'control_id',
    'namespace',
    'memory_id',
    'typed_identity',
    'parent_content_digest',
    'content_digest',
    'deleted_at',
    'proposal_id',
    'control_digest',
  ],
  handoff_claims: [
    'claim_id',
    'session_base',
    'handoff_generation',
    'owner_session',
    'state',
    'memory_id',
    'accepted_at',
    'acknowledged_at',
    'released_at',
  ],
  storage_operations: [
    'operation_id',
    'phase',
    'memory_id',
    'namespace',
    'body_path',
    'staging_path',
    'preimage_path',
    'preimage_existed',
    'content_digest',
    'body_file_digest',
    'expected_revision',
    'created_at',
    'updated_at',
  ],
  storage_settings: ['key', 'value'],
};

export function createStorageSchema(db: SqliteConnection): void {
  for (const statement of storageSchemaStatements) db.exec(statement);
  db.exec(`PRAGMA user_version = ${memorySchemaVersion}`);
}

export function assertStorageUserVersion(db: SqliteConnection): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
  const version = row?.user_version;
  if (version !== memorySchemaVersion) {
    throw new UnsupportedSchemaError('Memory SQLite', version ?? 'unknown', memorySchemaVersion);
  }
}

/** Read-only table/column contract check; never repairs. */
export function storageSchemaIssues(db: SqliteConnection): string[] {
  const issues: string[] = [];
  const objects = db
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE type IN ('table', 'index')")
    .all() as Array<{ type: string; name: string; sql: string | null }>;
  const tables = new Set(objects.filter((row) => row.type === 'table').map((row) => row.name));
  for (const [table, columns] of Object.entries(storageSchemaColumns)) {
    if (!tables.has(table)) {
      issues.push(`Missing table: ${table}`);
      continue;
    }
    const actual = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
    for (const column of columns) {
      if (!actual.includes(column)) issues.push(`Missing column: ${table}.${column}`);
    }
    for (const column of actual) {
      if (!columns.includes(column)) issues.push(`Unexpected column: ${table}.${column}`);
    }
  }
  // Column names alone cannot prove the contract: normalized CREATE statements
  // must also match, covering PRIMARY KEY/UNIQUE/CHECK/DEFAULT and foreign-key
  // actions. Same columns with different constraints fail closed.
  const normalized = (sql: string) => sql.replace(/\s+/gu, '').toLowerCase();
  const actualByName = new Map(objects.map((row) => [row.name, row]));
  for (const statement of storageSchemaStatements) {
    const nameMatch = statement.match(/CREATE (?:TABLE|INDEX) (\w+)/i);
    const name = nameMatch?.[1];
    if (name === undefined) continue;
    const actual = actualByName.get(name);
    if (!actual) {
      issues.push(`Missing schema object: ${name}`);
      continue;
    }
    if (actual.sql === null || normalized(actual.sql) !== normalized(statement)) {
      issues.push(`Schema definition constraint mismatch: ${name}`);
    }
  }
  const expectedIndexes = new Set(
    storageSchemaStatements.flatMap((statement) => {
      const match = statement.match(/CREATE INDEX (\w+)/i);
      return match?.[1] === undefined ? [] : [match[1]];
    }),
  );
  for (const row of objects) {
    if (row.type !== 'index' || row.sql === null) continue;
    if (!expectedIndexes.has(row.name)) issues.push(`Unexpected index: ${row.name}`);
  }
  return issues;
}
