import { randomUUID } from 'node:crypto';
import type { SqliteConnection } from '../driver/contracts.js';

/**
 * Phased cross-resource write journal (WP2 T02-07, design §3.3.4):
 *
 * ```text
 * prepared → body-replaced → metadata-committed → committed
 * ```
 *
 * The metadata commit is the rollback boundary: before it the pre-image can be
 * restored and the operation aborted; after it only roll-forward is allowed.
 * SQLite transactions and filesystem renames are not one atomic unit; the
 * storage_operations journal plus staging/pre-image digests make every crash
 * point recoverable. The caller must hold the Memory root lock.
 */
const storageWritePhases = [
  'prepared',
  'body-replaced',
  'metadata-committed',
  'committed',
] as const;
type StorageWritePhase = (typeof storageWritePhases)[number];

const faultPoints = [
  'before-journal',
  'after-journal',
  'after-staging',
  'after-prepared',
  'before-rename',
  'after-rename',
  'before-metadata-commit',
  'after-metadata-commit',
  'check',
  'before-committed',
  'after-committed',
  'cleanup',
] as const;
export type FaultPoint = (typeof faultPoints)[number];

/** Thrown by injectors to simulate a process crash: the scene stays untouched. */
export class SimulatedCrashError extends Error {
  constructor(readonly point: FaultPoint) {
    super(`Simulated crash at ${point}`);
    this.name = 'SimulatedCrashError';
  }
}

export interface FaultInjector {
  inject(point: FaultPoint): void;
}

export interface StorageOperationRow {
  operation_id: string;
  phase: StorageWritePhase | 'rolled-back';
  memory_id: string;
  namespace: string;
  body_path: string;
  staging_path: string;
  preimage_path: string | null;
  preimage_existed: number;
  content_digest: string;
  body_file_digest: string;
  expected_revision: number | null;
  created_at: string;
  updated_at: string;
}

export function newOperationId(): string {
  return `op_${randomUUID().replaceAll('-', '')}`;
}

export function readStorageOperation(
  db: SqliteConnection,
  operationId: string,
): StorageOperationRow | undefined {
  return db
    .prepare('SELECT * FROM storage_operations WHERE operation_id = ? LIMIT 1')
    .get(operationId) as StorageOperationRow | undefined;
}

export function pendingStorageOperations(db: SqliteConnection): StorageOperationRow[] {
  return db
    .prepare(
      `SELECT * FROM storage_operations
       WHERE phase NOT IN ('committed', 'rolled-back')
       ORDER BY created_at, operation_id LIMIT 64`,
    )
    .all() as unknown as StorageOperationRow[];
}

export function setPhase(
  db: SqliteConnection,
  operationId: string,
  phase: string,
  now: string,
): void {
  db.prepare('UPDATE storage_operations SET phase = ?, updated_at = ? WHERE operation_id = ?').run(
    phase,
    now,
    operationId,
  );
}
