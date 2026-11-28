import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { sha256Prefixed as sha256Text } from '@harnessmith/shared/text/sha256';
import type { Runtime } from '../../../types.js';
import { parseFrontmatterDocument } from '../../contract/frontmatter.js';
import { isPortablePathComponent } from '../../contract/portable-path-component.js';
import { isAtxHeading, parseAtxHeading } from '../../documentation/markdown-heading.js';
import { calendarDate } from '../../filesystem/calendar-date.js';
import {
  assertHandoffSessionId,
  handoffIdentityFromMetadata,
} from '../../memory/core/memory-handoff-identity.js';
import { type HandoffOptions, renderHandoff } from '../../memory/handoff/memory-handoff.js';
import { assertPortableTaskId } from '../../task/task-model.js';
import type { BackupResourceContent } from './backup-contract.js';

/**
 * Backup-only Handoff transfer contract (ADR-0002 §5.3). Active/blocked replace
 * handoffs are exported as a sanitised brief carrying only the structured
 * metadata needed to continue work: objective, next action, task identity and
 * a source digest. Sensitive section bodies never enter the brief. Restore
 * binds the brief to the new Task created from the coordinated task transfer;
 * a handoff alone never constructs a Task.
 */
export interface HandoffTransferBrief {
  format: 'harnessmith-handoff-transfer';
  schemaVersion: 1;
  sourceTaskId: string;
  sourcePath: string;
  sessionId: string;
  objective: string;
  nextAction: string;
  status: 'active' | 'blocked';
  sourceDigest: string;
}

const maximumBriefFieldCharacters = 4000;
const canonicalSessionPath = /^sessions\/(\d{4})\/(\d{2})\/(\d{2})\/([^/]+)\.md$/;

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

function requiredSection(body: string, title: string, sourcePath: string): string {
  const lines = body.split(/\r?\n/);
  const indexes = lines.flatMap((line, index) => (isAtxHeading(line, 1, title) ? [index] : []));
  const [index] = indexes;
  if (indexes.length !== 1 || index === undefined || lines[index] !== `# ${title}`) {
    throw new Error(
      `Active handoff cannot be transferred: ${sourcePath} (non-canonical or missing # ${title})`,
    );
  }
  const end = lines.findIndex(
    (line, lineIndex) => lineIndex > index && parseAtxHeading(line)?.level === 1,
  );
  const content = lines
    .slice(index + 1, end < 0 ? lines.length : end)
    .join('\n')
    .trim();
  if (!content || content.length > maximumBriefFieldCharacters) {
    throw new Error(
      `Active handoff cannot be transferred: ${sourcePath} (# ${title} is empty or too large)`,
    );
  }
  return content;
}

/**
 * Minimal backup-specific read of an active/blocked replace handoff. Only the
 * canonical objective and next sections are extracted; facts, decisions,
 * verification, open items and completed history are never read into a brief.
 */
export function parseActiveHandoffTransfer(
  sourcePath: string,
  content: string,
): HandoffTransferBrief {
  const fail = (reason: string): Error =>
    new Error(`Active handoff cannot be transferred: ${sourcePath} (${reason})`);
  if (!canonicalSessionPath.test(sourcePath) || !portableSourcePath(sourcePath)) {
    throw fail('non-canonical sessions path');
  }
  const document = parseFrontmatterDocument(content);
  const metadata = document.metadata;
  if (metadata.get('type') !== 'session-handoff' || metadata.get('memory-kind') !== 'episode') {
    throw fail('not a typed session handoff');
  }
  if (metadata.get('snapshot-mode') !== 'replace') throw fail('unsupported snapshot mode');
  const status = metadata.get('status');
  if (status !== 'active' && status !== 'blocked') throw fail('not an active or blocked handoff');
  let sessionId: string;
  try {
    sessionId = handoffIdentityFromMetadata(metadata).sessionId;
  } catch {
    throw fail('invalid session identity');
  }
  const taskId = metadata.get('task-id');
  if (typeof taskId !== 'string' || !taskId.trim()) throw fail('missing task binding');
  try {
    assertPortableTaskId(taskId);
  } catch {
    throw fail('invalid task binding');
  }
  const objective = requiredSection(document.body, '当前目标', sourcePath);
  const nextAction = requiredSection(document.body, '下一步', sourcePath);
  return {
    format: 'harnessmith-handoff-transfer',
    schemaVersion: 1,
    sourceTaskId: taskId,
    sourcePath,
    sessionId,
    objective,
    nextAction,
    status,
    sourceDigest: sha256Text(content),
  };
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
  if (
    value.format !== 'harnessmith-handoff-transfer' ||
    value.schemaVersion !== 1 ||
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
  const session = canonicalSessionPath.exec(value.sourcePath);
  if (!session || !portableSourcePath(value.sourcePath) || session[4] !== value.sessionId) {
    throw invalid();
  }
  try {
    assertPortableTaskId(value.sourceTaskId);
    assertHandoffSessionId(value.sessionId);
  } catch {
    throw invalid();
  }
  return {
    format: 'harnessmith-handoff-transfer',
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
 * Renders the restored replace handoff under a fresh bundle-scoped session
 * identity bound to the new Task. The source task stays a textual historical
 * pointer; it never becomes a live task reference.
 */
export function restoredHandoffDocument(
  runtime: Runtime,
  brief: HandoffTransferBrief,
  newTaskId: string,
  projectRoot: string,
  memoryRoot: string,
  bundleDigest: string,
): { path: string; content: string; title: string } {
  const date = calendarDate(runtime);
  const sessionBase = `restore-${createHash('sha256')
    .update(`${bundleDigest}\0${brief.sourcePath}`)
    .digest('hex')
    .slice(0, 12)}`;
  assertHandoffSessionId(sessionBase);
  const title = `Restore ${brief.sourceTaskId}`;
  const options: HandoffOptions = {
    session: sessionBase,
    taskId: newTaskId,
    title,
    objective: brief.objective,
    completed: `Restored from backup transfer brief. Source task ${brief.sourceTaskId} is a historical pointer only; re-verify acceptance in this workspace.`,
    next: brief.nextAction,
    reason: 'manual',
    status: brief.status,
    scope: [],
    sourceRefs: [`task:${newTaskId}`],
  };
  const content = renderHandoff(
    runtime,
    options,
    { sessionBase, generation: 1, sessionId: sessionBase },
    projectRoot,
    date,
    date,
  );
  // calendarDate guarantees a YYYY-MM-DD shape; split it straight into the
  // canonical session path without an unreachable defensive branch.
  return {
    path: join(memoryRoot, 'sessions', ...date.split('-'), `${sessionBase}.md`),
    content,
    title,
  };
}
