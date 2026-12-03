import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Evaluator-owned read-only observation of the managed schema 2 store.
 *
 * The public read-only CLI (`memory list`, `memory check`, `memory status`,
 * `memory profile-list`, `bootstrap`) is the primary independent observation
 * surface. A few persisted facts have no CLI projection — link directions,
 * the document `type` column, source rows and handoff session relevance — so
 * the evaluator inspects those directly through the published schema 2 tables
 * with a read-only connection. This module never writes, repairs, migrates or
 * initializes anything, and it never imports product storage helpers.
 */

/**
 * Resolve the real central-store memory root behind the checkout projection.
 * Schema 2 projects publish `.agent-docs` as a symlink into
 * `<central-store>/projects/<projectId>/agent-docs`; the managed layout lives
 * there, not in the checkout. Returns null when the projection is absent.
 *
 * @param {string} repo
 * @returns {string | null}
 */
export function projectMemoryRealRoot(repo) {
  const link = join(repo, '.agent-docs');
  let entry;
  try {
    entry = lstatSync(link);
  } catch {
    return null;
  }
  if (entry.isSymbolicLink()) {
    try {
      return realpathSync.native(link);
    } catch {
      return null;
    }
  }
  return entry.isDirectory() ? link : null;
}

/**
 * Open one managed root read-only. Fail closed when the database is absent:
 * a missing store is never treated as an empty healthy store.
 *
 * @param {string} root
 * @returns {import('node:sqlite').DatabaseSync}
 */
function openReadOnly(root) {
  const dbPath = join(root, 'metadata.sqlite');
  if (!existsSync(dbPath)) {
    throw new Error(`Managed schema 2 database is absent: ${dbPath}`);
  }
  return new DatabaseSync(dbPath, { readOnly: true });
}

/**
 * @template T
 * @param {string} root
 * @param {(db: import('node:sqlite').DatabaseSync) => T} operation
 * @returns {T}
 */
function withReadOnlyStore(root, operation) {
  const db = openReadOnly(root);
  try {
    return operation(db);
  } finally {
    db.close();
  }
}

/**
 * @typedef {{
 *   memory_id: string,
 *   namespace: string,
 *   body_path: string,
 *   type: string,
 *   kind: string,
 *   status: string,
 *   title: string,
 *   summary: string,
 *   relevance_sessions: string,
 *   retention: string | null,
 *   created_at: string,
 *   updated_at: string,
 *   revision: number,
 * }} StoreDocumentRow
 */

/**
 * Canonical document rows, stably ordered by identity.
 *
 * @param {string} root
 * @returns {StoreDocumentRow[]}
 */
export function storeDocumentRows(root) {
  return withReadOnlyStore(
    root,
    (db) =>
      /** @type {StoreDocumentRow[]} */ (
        db
          .prepare(
            `SELECT memory_id, namespace, body_path, type, kind, status, title, summary,
                  relevance_sessions, retention, created_at, updated_at, revision
           FROM memory_documents ORDER BY memory_id`,
          )
          .all()
      ),
  );
}

/**
 * @param {string} root
 * @returns {{ source_memory_id: string, target_memory_id: string, relation: string }[]}
 */
export function storeLinkRows(root) {
  return withReadOnlyStore(
    root,
    (db) =>
      /** @type {{ source_memory_id: string, target_memory_id: string, relation: string }[]} */ (
        db
          .prepare(
            `SELECT source_memory_id, target_memory_id, relation
           FROM memory_links ORDER BY source_memory_id, target_memory_id, relation`,
          )
          .all()
      ),
  );
}

/**
 * @param {string} root
 * @returns {{ memory_id: string, source_ref: string }[]}
 */
export function storeSourceRows(root) {
  return withReadOnlyStore(
    root,
    (db) =>
      /** @type {{ memory_id: string, source_ref: string }[]} */ (
        db
          .prepare(
            'SELECT memory_id, source_ref FROM memory_sources ORDER BY memory_id, source_ref',
          )
          .all()
      ),
  );
}

/**
 * Derived Core references (the rebuildable projection, never a Markdown file).
 *
 * @param {string} root
 * @returns {string[]}
 */
export function storeCoreReferences(root) {
  return withReadOnlyStore(root, (db) =>
    db
      .prepare('SELECT reference FROM core_entries ORDER BY rank, reference')
      .all()
      .map((row) => String(row.reference)),
  );
}

/**
 * Parse the schema 2 identity frontmatter from one managed body. Returns null
 * for any non-identity content; legacy frontmatter is never accepted.
 *
 * @param {string} content
 * @returns {string | null}
 */
export function bodyMemoryId(content) {
  const match = String(content ?? '').match(
    /^---\n(?:schemaVersion: 2\nmemoryId: (mem_[a-f0-9]{32})|memoryId: (mem_[a-f0-9]{32})\nschemaVersion: 2)\n---\n/u,
  );
  return match ? (match[1] ?? match[2] ?? null) : null;
}
