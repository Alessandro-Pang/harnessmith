import type { SqliteConnection } from '../storage/driver/contracts.js';
import { withImmediateTransaction } from '../storage/storage-db.js';
import type { CaptureEvent } from './capture-events.js';

/**
 * Rebuild the SQLite `capture_events` projection from the device event stream.
 * The projection is disposable; the JSONL stream remains the audit fact source.
 */
export function projectCaptureEvents(db: SqliteConnection, entries: readonly CaptureEvent[]): void {
  withImmediateTransaction(db, () => {
    db.exec('DELETE FROM capture_events');
    const insert = db.prepare(
      `INSERT INTO capture_events (
        event_id, run_id, namespace, candidate_kind, candidate_digest, outcome, reason_code,
        memory_id, occurred_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const event of entries.slice(-2000)) {
      insert.run(
        event.eventId,
        event.runId,
        event.namespace ?? null,
        event.candidateKind ?? null,
        event.candidateDigest ?? null,
        event.outcome,
        event.reasonCode,
        event.memoryId ?? null,
        event.at,
      );
    }
  });
}
