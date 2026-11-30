import type { SqliteConnection } from '../storage/driver/contracts.js';
import type { MemoryNamespace } from '../storage/memory-identity.js';
import { boundedAll, storageQueryRowLimit } from '../storage/storage-db.js';
import type { DocumentRow } from '../storage/storage-rows.js';
import type { VerificationIdentity } from '../verification/source-verification.js';
import { effectiveVerificationState } from '../verification/verification-state.js';

/** Canonical-table statistics for one readable managed root (bounded reads). */
export interface StorageStatistics {
  documentsByKind: Record<string, number>;
  documentsByStatus: Record<string, number>;
  documentsByVerification: Record<string, number>;
  profileDimensions: number;
  coreReachable: { reachable: number; active: number };
  unindexedDocuments: number;
  verificationWindow: { assessed: number; total: number; truncated: boolean };
}

function countBy(rows: Array<{ key: string; total: number }>): Record<string, number> {
  return Object.fromEntries(rows.map((row) => [row.key, row.total]));
}

/** Hard annotation cap, aligned with the `memory check` document budget. */
const verificationAnnotationLimit = 10_000;

export function dbStatistics(
  db: SqliteConnection,
  stateRoot: string,
  identity: VerificationIdentity,
): StorageStatistics {
  const documentsByKind = countBy(
    db
      .prepare('SELECT kind AS key, COUNT(*) AS total FROM memory_documents GROUP BY kind LIMIT 64')
      .all() as Array<{ key: string; total: number }>,
  );
  const documentsByStatus = countBy(
    db
      .prepare(
        'SELECT status AS key, COUNT(*) AS total FROM memory_documents GROUP BY status LIMIT 64',
      )
      .all() as Array<{ key: string; total: number }>,
  );
  const active = (
    db.prepare("SELECT COUNT(*) AS total FROM memory_documents WHERE status = 'active'").get() as {
      total: number;
    }
  ).total;
  // Exact COUNT, not a capped id list: reachability must stay correct beyond
  // the bounded list window used for review candidates.
  const unreachable = (
    db
      .prepare(
        `SELECT COUNT(*) AS total FROM memory_documents
         WHERE status = 'active'
           AND memory_id NOT IN (SELECT memory_id FROM core_entries WHERE memory_id IS NOT NULL)`,
      )
      .get() as { total: number }
  ).total;
  const profileDimensions = (
    db.prepare('SELECT COUNT(*) AS total FROM profile_entries').get() as { total: number }
  ).total;
  // Real device-local verification annotation (WP4): cheap, no external source
  // reads. Full bounded pagination keeps the statistic honest beyond one page;
  // the hard cap is reported as truncation, never silently dropped.
  const documentsByVerification: Record<string, number> = {};
  const total = (
    db.prepare('SELECT COUNT(*) AS total FROM memory_documents').get() as { total: number }
  ).total;
  const budget = Math.min(total, verificationAnnotationLimit);
  let assessed = 0;
  let lastId: string | undefined;
  while (assessed < budget) {
    const pageSize = Math.min(storageQueryRowLimit, budget - assessed);
    const rows = boundedAll<DocumentRow>(
      db,
      `SELECT * FROM memory_documents
       ${lastId === undefined ? '' : 'WHERE memory_id > ?'}
       ORDER BY memory_id LIMIT ?`,
      lastId === undefined ? [pageSize] : [lastId, pageSize],
      pageSize,
    );
    if (rows.length === 0) break;
    for (const row of rows) {
      const { state } = effectiveVerificationState(
        stateRoot,
        row.namespace as MemoryNamespace,
        row,
        identity,
      );
      documentsByVerification[state] = (documentsByVerification[state] ?? 0) + 1;
    }
    assessed += rows.length;
    lastId = rows[rows.length - 1]?.memory_id;
  }
  return {
    documentsByKind,
    documentsByStatus,
    documentsByVerification,
    profileDimensions,
    coreReachable: { reachable: active - unreachable, active },
    unindexedDocuments: unreachable,
    verificationWindow: { assessed, total, truncated: assessed < total },
  };
}
