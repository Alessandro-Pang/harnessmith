import { existsSync } from 'node:fs';
import { storageDbPath, withStorageDb } from '../storage-db.js';
import { StorageFailureError } from '../storage-errors.js';
import { managedRegularFileIssues } from '../storage-files.js';
import { detectStorageLayout } from '../storage-layout.js';
import { runDatabaseChecks } from './storage-check-db.js';

/**
 * Read-only schema 2 `memory check` (WP2 T02-08): SQLite integrity, foreign
 * keys, schema contract, DB↔body identity/digest, missing/orphan content,
 * illegal links, Core reachability and recovery scene. It never repairs;
 * repair only happens through explicit `recover`.
 */
export {
  documentConsistencyIssues,
  maximumStorageBodyBytes,
  readStorageBody,
} from '../storage-body.js';

interface StorageCheckItem {
  id: string;
  status: 'passed' | 'failed';
  message: string;
}

export interface StorageCheckReport {
  version: 2;
  root: string;
  valid: boolean;
  storageState: 'managed' | 'recovery-required';
  totalDocuments: number;
  checks: StorageCheckItem[];
  issues: string[];
}

export function storageCheck(root: string): StorageCheckReport {
  const layout = detectStorageLayout(root);
  if (layout !== 'managed') {
    throw new StorageFailureError(
      layout === 'legacy' ? 'storage-inconsistent' : 'layout-occupied',
      `Memory root is not a managed schema 2 layout: ${root}`,
    );
  }
  const checks: StorageCheckItem[] = [];
  const issues: string[] = [];
  const record = (id: string, problems: string[], okMessage: string) => {
    if (problems.length > 0) {
      checks.push({ id, status: 'failed', message: problems.join('; ') });
      issues.push(...problems);
    } else {
      checks.push({ id, status: 'passed', message: okMessage });
    }
  };

  // DB/WAL/SHM file safety is verified before opening: an unsafe store stays
  // reportable instead of throwing, and nothing is opened or repaired.
  const dbPath = storageDbPath(root);
  const fileIssues = managedRegularFileIssues(dbPath, 'Memory SQLite database');
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = `${dbPath}${suffix}`;
    if (existsSync(sidecar)) {
      fileIssues.push(...managedRegularFileIssues(sidecar, `Memory SQLite sidecar ${suffix}`));
    }
  }
  if (fileIssues.length > 0) {
    record('db-file-safety', fileIssues, 'DB/WAL/SHM are non-linked regular 0600 files');
    return {
      version: 2,
      root,
      valid: false,
      storageState: 'managed',
      totalDocuments: 0,
      checks,
      issues,
    };
  }
  record('db-file-safety', [], 'DB/WAL/SHM are non-linked regular 0600 files');

  let totalDocuments = 0;
  withStorageDb(
    root,
    (db) => {
      totalDocuments = (
        db.prepare('SELECT COUNT(*) AS total FROM memory_documents').get() as { total: number }
      ).total;
      return runDatabaseChecks(db, root, record);
    },
    { readOnly: true },
  );

  const recoveryRequired = issues.some((issue) => issue.startsWith('recovery-required'));
  return {
    version: 2,
    root,
    valid: issues.length === 0,
    storageState: recoveryRequired ? 'recovery-required' : 'managed',
    totalDocuments,
    checks,
    issues,
  };
}
