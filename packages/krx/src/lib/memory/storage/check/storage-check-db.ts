import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import { containsHighConfidenceSecret } from '@kyrbis/shared/security/high-confidence-secret';
import { coreUnreachableDocuments, staleCoreEntries } from '../core-projection.js';
import type { SqliteConnection } from '../driver/contracts.js';
import { namespaceFromId } from '../memory-identity.js';
import { documentConsistencyIssues, readStorageBody, walkDocumentRows } from '../storage-body.js';
import { boundedAll } from '../storage-db.js';
import { StorageFailureError } from '../storage-errors.js';
import { storageSchemaIssues } from '../storage-schema.js';

const checkDocumentLimit = 10_000;
const checkTreeEntryLimit = 20_000;

interface OperationRow {
  operation_id: string;
  phase: string;
  staging_path: string;
  preimage_path: string | null;
}

function recoverySceneIssues(db: SqliteConnection, root: string): string[] {
  const issues: string[] = [];
  const operations = boundedAll<OperationRow>(
    db,
    'SELECT operation_id, phase, staging_path, preimage_path FROM storage_operations ORDER BY operation_id LIMIT 1024',
    [],
    1024,
  );
  const live = new Map(operations.map((operation) => [operation.operation_id, operation]));
  for (const operation of operations) {
    if (!['committed', 'rolled-back'].includes(operation.phase)) {
      issues.push(`recovery-required: operation ${operation.operation_id} is ${operation.phase}`);
    }
  }
  for (const directory of ['staging', 'recovery']) {
    const path = join(root, directory);
    if (!existsSync(path)) continue;
    for (const name of readdirSync(path)) {
      const match = name.match(/^(op_[a-f0-9]{32})\.(?:md|preimage\.md)$/);
      const operation = match?.[1] === undefined ? undefined : live.get(match[1]);
      if (!operation) {
        issues.push(`orphan-staging: ${directory}/${name}`);
        continue;
      }
      if (operation.phase === 'committed' || operation.phase === 'rolled-back') {
        issues.push(`committed-cleanup-required: ${directory}/${name}`);
      }
    }
  }
  return issues;
}

function contentTreeIssues(
  root: string,
  known: ReadonlySet<string>,
  knownComplete: boolean,
): string[] {
  const issues: string[] = [];
  const contentRoot = join(root, 'content');
  if (!existsSync(contentRoot)) return issues;
  let entries = 0;
  for (const namespaceName of readdirSync(contentRoot)) {
    const namespacePath = join(contentRoot, namespaceName);
    assertSafePath(root, namespacePath);
    const namespaceEntry = lstatSync(namespacePath);
    if (namespaceEntry.isSymbolicLink() || !namespaceEntry.isDirectory()) {
      issues.push(`non-canonical content entry: content/${namespaceName}`);
      continue;
    }
    try {
      namespaceFromId(namespaceName);
    } catch {
      issues.push(`non-canonical namespace directory: content/${namespaceName}`);
    }
    for (const fileName of readdirSync(namespacePath)) {
      entries += 1;
      if (entries > checkTreeEntryLimit) {
        throw new StorageFailureError(
          'storage-inconsistent',
          'Memory content tree budget exceeded',
        );
      }
      const relative = `content/${namespaceName}/${fileName}`;
      const filePath = join(root, relative);
      const fileEntry = lstatSync(filePath);
      if (fileEntry.isSymbolicLink() || !fileEntry.isFile() || fileEntry.nlink !== 1) {
        issues.push(`non-linked regular file required: ${relative}`);
        continue;
      }
      assertSafePath(root, filePath);
      if (!/^mem_[a-f0-9]{32}\.md$/.test(fileName)) {
        issues.push(`non-canonical body path: ${relative}`);
        continue;
      }
      // Orphan detection is only authoritative when the known body-path set
      // covers the whole store; a partial (budget-exhausted) set would mislabel
      // unexamined documents' bodies as orphans.
      if (knownComplete && !known.has(relative)) issues.push(`orphan content: ${relative}`);
    }
  }
  if (!knownComplete) {
    issues.push(
      'content-tree check incomplete: known body paths are partial (row budget exhausted); orphan detection is not authoritative',
    );
  }
  return issues;
}

/**
 * All DB-side check stages for one managed root. The caller owns the check
 * ledger; this module only reports problems through the shared record helper.
 */
export function runDatabaseChecks(
  db: SqliteConnection,
  root: string,
  record: (id: string, problems: string[], okMessage: string) => void,
): number {
  record('user-version', [], 'user_version = 2');
  const integrity = db.prepare('PRAGMA integrity_check').all() as Array<{
    integrity_check: string;
  }>;
  record(
    'sqlite-integrity',
    integrity.flatMap((row) => (row.integrity_check === 'ok' ? [] : [row.integrity_check])),
    'integrity_check ok',
  );
  const foreignKeys = db.prepare('PRAGMA foreign_key_check').all() as Array<{
    table: string;
    rowid: number;
    parent: string;
  }>;
  record(
    'foreign-keys',
    foreignKeys.map((row) => `illegal link: ${row.table} rowid ${row.rowid} -> ${row.parent}`),
    'foreign_key_check clean',
  );
  record('schema-contract', storageSchemaIssues(db), 'schema 2 tables/columns match');
  record('recovery-scene', recoverySceneIssues(db, root), 'no pending storage operations');

  const bodyIssues: string[] = [];
  const secretIssues: string[] = [];
  const known = new Set<string>();
  // One bounded keyset walk drives every per-document stage (identity/digest and
  // secret scan) and collects the content-tree known set, so all checks share the
  // same pagination and the same exhausted-budget disclosure.
  const walk = walkDocumentRows(
    db,
    (row) => {
      known.add(row.body_path);
      const problems = documentConsistencyIssues(db, root, row.memory_id);
      bodyIssues.push(...problems);
      if (problems.length === 0) {
        const content = readStorageBody(root, row.body_path);
        if (containsHighConfidenceSecret(content)) {
          secretIssues.push(`secret-detected: ${row.body_path}`);
        }
      }
    },
    { rowBudget: checkDocumentLimit },
  );
  if (!walk.complete) {
    bodyIssues.push(
      `storage check incomplete: ${walk.examined}/${walk.total} document(s) examined (row budget exhausted); unexamined documents are not verified healthy`,
    );
  }
  record('db-body-identity', bodyIssues, 'every document row matches its body identity/digest');
  record('secret-scan', secretIssues, 'no high-confidence secret material');
  record(
    'content-tree',
    contentTreeIssues(root, known, walk.complete),
    'no orphan or non-canonical content',
  );

  const unreachable = coreUnreachableDocuments(db);
  const stale = staleCoreEntries(db);
  const profileCount = (
    db.prepare('SELECT COUNT(*) AS total FROM profile_entries').get() as { total: number }
  ).total;
  const profileCoreCount = (
    db.prepare("SELECT COUNT(*) AS total FROM core_entries WHERE entry_kind = 'profile'").get() as {
      total: number;
    }
  ).total;
  const profileIssues =
    profileCount > 0 === profileCoreCount > 0
      ? []
      : ['profile core projection does not match profile_entries'];
  record(
    'core-reachability',
    [
      ...unreachable.map((memoryId) => `active document not core-reachable: ${memoryId}`),
      ...stale.map((reference) => `stale core entry: ${reference}`),
      ...profileIssues,
    ],
    'active documents are core-reachable',
  );
  return walk.examined;
}
