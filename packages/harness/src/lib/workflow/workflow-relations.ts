import { existsSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { assertSafePath, canonicalPath } from '@harnessmith/shared/filesystem/path';
import { parseFrontmatter } from '../contract/frontmatter.js';
import {
  buildWorkflowRelationReport,
  type MemoryRelationInput,
  type WorkflowRelationReport,
} from '../contract/workflow-relations.js';
import { listFiles } from '../filesystem/file-discovery.js';
import { isInside, readMemoryDocument } from '../memory/core/memory-path.js';
import {
  type CurationDocument,
  loadCurationDocuments,
} from '../memory/curation/memory-curation-documents.js';
import { readTask, taskBelongsToCheckout } from '../task/task-store.js';

/**
 * I/O composition for workflow relations. The pure report contract (types,
 * task reference parsing, handoff transition rule, report builder) lives in
 * `lib/contract/workflow-relations.ts`; callers import it from there directly.
 */

export function assertAcceptanceEvidenceRole(
  projectRoot: string,
  file: string,
  memoryRoot: string,
): void {
  const canonicalRoot = canonicalPath(projectRoot);
  const absolute = canonicalPath(resolve(canonicalRoot, file));
  if (extname(absolute).toLowerCase() !== '.md' || !isInside(memoryRoot, absolute)) return;
  // Central memory lives outside the checkout; the memory root authorizes it.
  assertSafePath(memoryRoot, absolute);
  if (parseFrontmatter(readMemoryDocument(absolute)).get('type') === 'session-handoff') {
    throw new Error('Handoff recovery state cannot be used as acceptance evidence');
  }
}

function relationDocument(document: CurationDocument): MemoryRelationInput {
  return {
    reference: document.reference,
    type: document.type,
    kind: document.kind,
    status: document.status,
    ...(document.workstream === undefined ? {} : { workstream: document.workstream }),
    ...(document.session === undefined ? {} : { session: document.session }),
    ...(document.taskId === undefined ? {} : { taskId: document.taskId }),
    sourceRefs: document.sourceRefs,
  };
}

export function workflowRelationsForProject(
  projectRoot: string,
  memoryRoot: string,
): WorkflowRelationReport {
  const workingRoot = join(memoryRoot, 'working');
  const tasks = existsSync(workingRoot)
    ? listFiles(workingRoot)
        .filter((path) => basename(path) === 'task.json')
        .map((path) => basename(dirname(path)))
        .filter((id) => taskBelongsToCheckout(projectRoot, id, memoryRoot))
        .map((id) => readTask(projectRoot, id, memoryRoot).value)
        .map(({ id, status }) => ({ id, status }))
    : [];
  return buildWorkflowRelationReport(
    tasks,
    loadCurationDocuments(memoryRoot).map(relationDocument),
  );
}
