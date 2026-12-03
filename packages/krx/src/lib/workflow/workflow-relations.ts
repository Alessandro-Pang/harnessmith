import { existsSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { assertSafePath, canonicalPath, isPathInside } from '@kyrbis/shared/filesystem/path';
import type { Runtime, TaskStatus } from '../../types.js';
import {
  buildWorkflowRelationReport,
  type MemoryRelationInput,
  type WorkflowRelationReport,
} from '../contract/workflow-relations.js';
import { listFiles } from '../filesystem/file-discovery.js';
import { centralProjectTaskRoot } from '../memory/project/central-store.js';
import { readStorageBody } from '../memory/storage/check/storage-check.js';
import { parseBodyDocument } from '../memory/storage/memory-digest.js';
import {
  type DocumentRow,
  readDocumentRow,
  readDocumentSources,
} from '../memory/storage/storage-rows.js';
import { resolveStorageScope, withStorageRead } from '../memory/storage/storage-transaction.js';
import { readTask, taskBelongsToCheckout } from '../task/task-store.js';

/**
 * Schema 2 workflow relations. Memory documents come from the managed SQLite
 * store; Tasks come from the independent central Task root. The pure report
 * contract stays in `lib/contract/workflow-relations.ts`.
 */

/**
 * A Handoff recovery snapshot (or any non-authoritative Memory body) must never
 * satisfy mechanical acceptance evidence. In schema 2 the identity lives in the
 * body frontmatter and the type in SQLite; a managed handoff body is rejected.
 */
export function assertAcceptanceEvidenceRole(
  runtime: Runtime,
  projectRoot: string,
  file: string,
  memoryRoot: string,
): void {
  const canonicalRoot = canonicalPath(projectRoot);
  const absolute = canonicalPath(resolve(canonicalRoot, file));
  if (!isPathInside(memoryRoot, absolute)) return;
  assertSafePath(memoryRoot, absolute);
  const bodyPath = relative(memoryRoot, absolute).split('\\').join('/');
  let memoryId: string;
  try {
    memoryId = parseBodyDocument(
      readStorageBody(memoryRoot, bodyPath),
      'Acceptance evidence',
    ).memoryId;
  } catch {
    // Not a managed schema 2 body; nothing here is Memory recovery state.
    return;
  }
  // A recognized managed body is non-authoritative Memory; recovery state in
  // particular must never satisfy acceptance evidence. Fail closed.
  let type: string | undefined;
  try {
    type = withStorageRead(runtime, projectRoot, (db) => readDocumentRow(db, memoryId)?.type);
  } catch {
    type = undefined;
  }
  if (type === undefined || type === 'handoff' || type === 'episode') {
    throw new Error('Handoff recovery state cannot be used as acceptance evidence');
  }
}

function relationInput(row: DocumentRow, sourceRefs: string[]): MemoryRelationInput {
  const workstreams = parseArray(row.relevance_workstreams);
  const sessions = parseArray(row.relevance_sessions);
  const taskId = sourceRefs
    .map((reference) => /^task:([^\s:]+)$/u.exec(reference)?.[1])
    .find((value): value is string => Boolean(value));
  return {
    reference: `memory:${row.memory_id}`,
    type: row.type,
    kind: row.kind,
    status: row.status,
    ...(workstreams[0] === undefined ? {} : { workstream: workstreams[0] }),
    ...(sessions[0] === undefined ? {} : { session: sessions[0] }),
    ...(taskId === undefined ? {} : { taskId }),
    sourceRefs,
  };
}

function parseArray(value: string): string[] {
  const parsed: unknown = JSON.parse(value);
  return Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === 'string')
    : [];
}

export function workflowRelationsForScope(
  runtime: Runtime,
  scopeInput: string | undefined,
): WorkflowRelationReport {
  const scope = resolveStorageScope(runtime, scopeInput);
  const projectRoot = scope.context.projectRoot ?? scopeInput ?? '.';
  // Tasks only exist in the independent central Task root of a bound project.
  // Global personal Memory has no Task store; the relation report then carries
  // Memory only, never a checkout-local or global Task fallback.
  let tasks: Array<{ id: string; status: TaskStatus }> = [];
  if (scope.rootKind === 'project' && scope.projectId) {
    const taskRoot = centralProjectTaskRoot(runtime, scope.projectId);
    const workingRoot = join(taskRoot, 'working');
    tasks = existsSync(workingRoot)
      ? listFiles(workingRoot)
          .filter((path) => basename(path) === 'task.json')
          .map((path) => basename(dirname(path)))
          .filter((id) => taskBelongsToCheckout(projectRoot, id, taskRoot))
          .map((id) => readTask(projectRoot, id, taskRoot).value)
          .map(({ id, status }) => ({ id, status }))
      : [];
  }
  const documents = withStorageRead(runtime, scopeInput, (db) => {
    const rows = db
      .prepare('SELECT * FROM memory_documents ORDER BY memory_id LIMIT 4096')
      .all() as unknown as DocumentRow[];
    return rows.map((row) => relationInput(row, readDocumentSources(db, row.memory_id)));
  });
  return buildWorkflowRelationReport(tasks, documents);
}
