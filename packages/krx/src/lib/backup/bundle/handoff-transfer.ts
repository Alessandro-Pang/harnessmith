import { createHash } from 'node:crypto';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { sha256Prefixed as sha256Text } from '@kyrbis/shared/text/sha256';
import { isPortablePathComponent } from '../../contract/portable-path-component.js';
import { assertHandoffSessionId } from '../../memory/handoff/handoff-identity.js';
import type { HandoffStorageOptions } from '../../memory/handoff/handoff-store-options.js';
import { readStorageBody } from '../../memory/storage/check/storage-check.js';
import type { SqliteConnection } from '../../memory/storage/driver/contracts.js';
import type { MemoryNamespace } from '../../memory/storage/memory-identity.js';
import { boundedAll } from '../../memory/storage/storage-db.js';
import { type DocumentRow, metadataWithSources } from '../../memory/storage/storage-rows.js';
import { assertPortableTaskId } from '../../task/task-model.js';
import type { BackupResourceContent } from './backup-contract.js';

/**
 * Backup-only Handoff transfer contract (design §3.6.2 / WP1 Task/Backup
 * integration). Active/blocked schema 2 handoffs are exported as a sanitised
 * brief carrying only the structured metadata needed to continue work:
 * objective, next action, task identity and a source digest. Sensitive section
 * bodies never enter the brief. Restore re-captures the handoff through the
 * schema 2 storage writer bound to the new Task created from the coordinated
 * task transfer; a handoff alone never constructs a Task.
 */
export interface HandoffTransferBrief {
  format: 'kyrbis-handoff-transfer';
  schemaVersion: 1;
  sourceTaskId: string;
  /** Schema 2 body path of the source handoff (content/<namespace-id>/<memoryId>.md). */
  sourcePath: string;
  /** Stable workstream identifier used to re-capture the handoff on restore. */
  sessionId: string;
  objective: string;
  nextAction: string;
  status: 'active' | 'blocked';
  sourceDigest: string;
}

const maximumBriefFieldCharacters = 4000;
const canonicalBodyPath = /^content\/([a-z0-9_-]+)\/(mem_[a-f0-9]{32})\.md$/;

const briefKeys = new Set([
  'format',
  'schemaVersion',
  'sourceTaskId',
  'sourcePath',
  'sessionId',
  'objective',
  'nextAction',
  'status',
  'sourceDigest',
]);

function portableSourcePath(path: string): boolean {
  if (path.includes('\\') || path.startsWith('/') || path !== path.normalize('NFC')) return false;
  return path.split('/').every((component) => isPortablePathComponent(component));
}

/** Extract one `## <Label>` narrative section from a schema 2 handoff body. */
function bodySection(body: string, label: string): string {
  const lines = body.split(/\r?\n/);
  const start = lines.indexOf(`## ${label}`);
  if (start < 0) return '';
  const end = lines.findIndex((line, index) => index > start && /^#{1,2} /.test(line));
  return lines
    .slice(start + 1, end < 0 ? lines.length : end)
    .join('\n')
    .trim();
}

function parseJsonArray(value: string): string[] {
  const parsed: unknown = JSON.parse(value);
  return Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === 'string')
    : [];
}

/**
 * Read active/blocked schema 2 handoffs from the managed store and produce
 * sanitised transfer briefs. Only objective/next/task identity are carried; the
 * narrative facts, decisions, verification and open sections never leave.
 */
export function activeHandoffTransferBriefs(
  db: SqliteConnection,
  root: string,
  namespace: MemoryNamespace,
): HandoffTransferBrief[] {
  const rows = boundedAll<DocumentRow>(
    db,
    `SELECT * FROM memory_documents
     WHERE namespace = ? AND type = 'handoff' AND status IN ('active', 'blocked')
     ORDER BY updated_at DESC, memory_id LIMIT 256`,
    [namespace],
  );
  const briefs: HandoffTransferBrief[] = [];
  for (const row of rows) {
    const metadata = metadataWithSources(db, row);
    const taskRef = metadata.sourceRefs.find((ref) => ref.startsWith('task:'));
    if (!taskRef) continue;
    const taskId = taskRef.slice('task:'.length);
    try {
      assertPortableTaskId(taskId);
    } catch {
      continue;
    }
    const sessionBase = parseJsonArray(row.relevance_workstreams)[0];
    if (!sessionBase) continue;
    try {
      assertHandoffSessionId(sessionBase);
    } catch {
      continue;
    }
    const body = readStorageBody(root, row.body_path);
    const objective = bodySection(body, 'Objective') || row.summary;
    const nextAction = bodySection(body, 'Next');
    if (!objective.trim() || !nextAction.trim()) continue;
    if (
      objective.length > maximumBriefFieldCharacters ||
      nextAction.length > maximumBriefFieldCharacters
    ) {
      continue;
    }
    briefs.push({
      format: 'kyrbis-handoff-transfer',
      schemaVersion: 1,
      sourceTaskId: taskId,
      sourcePath: row.body_path,
      sessionId: sessionBase,
      objective,
      nextAction,
      status: row.status as 'active' | 'blocked',
      sourceDigest: sha256Text(body),
    });
  }
  return briefs;
}

export function handoffTransferPath(sourcePath: string): string {
  const digest = createHash('sha256').update(sourcePath).digest('hex');
  return `transfer/handoffs/${digest}.json`;
}

export function handoffTransferContent(brief: HandoffTransferBrief): string {
  return `${JSON.stringify(brief, null, 2)}\n`;
}

export function readHandoffTransferBrief(resource: BackupResourceContent): HandoffTransferBrief {
  const invalid = (): Error => new Error(`Invalid handoff transfer brief: ${resource.path}`);
  const value = JSON.parse(resource.content) as Record<string, unknown>;
  if (value.schemaVersion !== 1) {
    throw new UnsupportedSchemaError('Handoff transfer brief', value.schemaVersion, 1);
  }
  if (
    value.format !== 'kyrbis-handoff-transfer' ||
    Object.keys(value).some((key) => !briefKeys.has(key)) ||
    typeof value.sourceTaskId !== 'string' ||
    typeof value.sourcePath !== 'string' ||
    typeof value.sessionId !== 'string' ||
    typeof value.objective !== 'string' ||
    !value.objective.trim() ||
    value.objective.length > maximumBriefFieldCharacters ||
    typeof value.nextAction !== 'string' ||
    !value.nextAction.trim() ||
    value.nextAction.length > maximumBriefFieldCharacters ||
    (value.status !== 'active' && value.status !== 'blocked') ||
    typeof value.sourceDigest !== 'string' ||
    !/^sha256:[a-f0-9]{64}$/.test(value.sourceDigest)
  ) {
    throw invalid();
  }
  if (!canonicalBodyPath.test(value.sourcePath) || !portableSourcePath(value.sourcePath)) {
    throw invalid();
  }
  try {
    assertPortableTaskId(value.sourceTaskId);
    assertHandoffSessionId(value.sessionId);
  } catch {
    throw invalid();
  }
  return {
    format: 'kyrbis-handoff-transfer',
    schemaVersion: 1,
    sourceTaskId: value.sourceTaskId,
    sourcePath: value.sourcePath,
    sessionId: value.sessionId,
    objective: value.objective,
    nextAction: value.nextAction,
    status: value.status,
    sourceDigest: value.sourceDigest,
  };
}

/**
 * Schema 2 capture options for the restored handoff, bound to the new Task under
 * a fresh bundle-scoped workstream identity. The source task stays a textual
 * historical pointer; it never becomes a live task reference.
 */
export function restoredHandoffOptions(
  brief: HandoffTransferBrief,
  newTaskId: string,
  bundleDigest: string,
): HandoffStorageOptions {
  const sessionBase = `restore-${createHash('sha256')
    .update(`${bundleDigest}\0${brief.sourcePath}`)
    .digest('hex')
    .slice(0, 12)}`;
  assertHandoffSessionId(sessionBase);
  return {
    session: sessionBase,
    taskId: newTaskId,
    title: `Restore ${brief.sourceTaskId}`,
    objective: brief.objective,
    completed: `Restored from backup transfer brief. Source task ${brief.sourceTaskId} is a historical pointer only; re-verify acceptance in this workspace.`,
    next: brief.nextAction,
    reason: 'manual',
    status: brief.status,
    scope: [],
    sourceRefs: [`task:${newTaskId}`],
  };
}
