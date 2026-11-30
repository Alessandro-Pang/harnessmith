import { readProfileEntry } from '../../memory/profile/profile-store.js';
import { documentConsistencyIssues } from '../../memory/storage/check/storage-check.js';
import type { SqliteConnection } from '../../memory/storage/driver/contracts.js';
import { readDocumentRow } from '../../memory/storage/storage-rows.js';
import type { SyncResourceProposal } from './sync-contract.js';

/**
 * Replay verification (design §3.6.4): after a crash between records-committed
 * and base-committed, recovery only proves the committed records still match
 * the staged remote digests. It never rewrites bodies or re-ingests controls.
 */
export function assertRecordsCommitted(
  db: SqliteConnection,
  root: string,
  records: readonly SyncResourceProposal[],
): void {
  for (const record of records) {
    if (record.kind === 'profile') {
      const entry = record.profileKey ? readProfileEntry(db, record.profileKey) : undefined;
      if (!entry || entry.content_digest !== record.remoteDigest) {
        throw new Error(`Sync replay profile digest drift: ${record.key}`);
      }
      continue;
    }
    if (!record.memoryId) throw new Error(`Sync replay record is missing memoryId: ${record.key}`);
    const row = readDocumentRow(db, record.memoryId);
    if (!row || row.content_digest !== record.remoteDigest) {
      throw new Error(`Sync replay record digest drift: ${record.key}`);
    }
    const issues = documentConsistencyIssues(db, root, record.memoryId);
    if (issues.length > 0) {
      throw new Error(`Sync replay record inconsistent: ${record.key}: ${issues.join('; ')}`);
    }
  }
}
