import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Runtime } from '../../types.js';
import { updateFrontmatter } from '../documentation/frontmatter.js';
import { calendarDate } from '../filesystem/calendar-date.js';
import { assertSafePath } from '../filesystem/safe-path.js';
import { memoryReference, resolveMemoryRoot } from '../memory/memory-path.js';
import { resolveProjectRoot } from '../project/project.js';
import { taskPath } from '../task/task-store.js';
import {
  type BackupResourceContent,
  backupArchiveYearMonth,
  type InspectedBackup,
  inspectProjectBackup,
  isArchivedSensitiveHistoryPath,
  sha256Text,
} from './backup-contract.js';
import { findIdentityByAliases, readProjectBinding } from './registry-files.js';
import { hasCompletedTransfer } from './restore-journal.js';
import { readTransferBrief, transferMatchesExisting, transferTaskId } from './task-restore.js';
import type { TaskTransferBrief } from './task-transfer.js';

type RestoreAction = 'create' | 'already-present' | 'conflict' | 'transfer';

interface RestoreResourceProposal {
  path: string;
  role: string;
  sourceDigest: string;
  action: RestoreAction;
  targetPath: string;
  targetTaskId?: string;
}

export interface BackupRestoreProposal {
  schemaVersion: 1;
  action: 'restore';
  proposalId: string;
  bundleId: string;
  bundleDigest: string;
  sourceDigest: string;
  sourceProjectId: string;
  targetProjectRoot: string;
  targetMemoryRoot: string;
  expiresOn: string;
  resources: RestoreResourceProposal[];
  conflicts: Array<{ path: string; reasonCode: string }>;
}

interface RestoreTransferPlan {
  brief: TaskTransferBrief;
  taskId: string;
  action: 'already-present' | 'transfer';
}

export interface DetailedRestorePlan {
  proposal: BackupRestoreProposal;
  inspected: InspectedBackup;
  entries: Array<{ path: string; content: string }>;
  durable: Array<{ source: BackupResourceContent; targetPath: string }>;
  transfers: RestoreTransferPlan[];
}

function sensitiveArchivePath(path: string): string {
  if (isArchivedSensitiveHistoryPath(path)) return path;
  const [first, second, third] = path.split('/');
  const date =
    first && second && third && /^\d{4}$/.test(second) && /^\d{2}$/.test(third)
      ? { year: second, month: third }
      : backupArchiveYearMonth('');
  return `_archive/${date.year}/${date.month}/imports/${path}`;
}

function fileAction(
  memoryRoot: string,
  targetPath: string,
  content: string,
): { action: 'create' | 'already-present' | 'conflict'; path?: string; content?: string } {
  assertSafePath(memoryRoot, targetPath);
  if (!existsSync(targetPath)) return { action: 'create', path: targetPath, content };
  const entry = lstatSync(targetPath);
  if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) {
    throw new Error(`Unsafe restore target: ${targetPath}`);
  }
  if (readFileSync(targetPath, 'utf8') === content) return { action: 'already-present' };
  return { action: 'conflict' };
}

interface PlannedResource {
  proposal: RestoreResourceProposal;
  entry?: { path: string; content: string };
  durable?: { source: BackupResourceContent; targetPath: string };
  transfer?: RestoreTransferPlan;
  conflict?: { path: string; reasonCode: string };
}

function planTransferResource(
  runtime: Runtime,
  source: BackupResourceContent,
  root: string,
  inspected: InspectedBackup,
  expiresOn: string,
): PlannedResource {
  const brief = readTransferBrief(source);
  const taskId = transferTaskId(
    inspected.manifest.bundleDigest,
    brief.sourceTaskId,
    brief.objective,
  );
  const targetPath = taskPath(root, taskId);
  const proposal: BackupRestoreProposal = {
    schemaVersion: 1,
    action: 'restore',
    proposalId: '',
    bundleId: inspected.manifest.bundleId,
    bundleDigest: inspected.manifest.bundleDigest,
    sourceDigest: inspected.manifest.sourceDigest,
    sourceProjectId: inspected.manifest.project.projectId,
    targetProjectRoot: root,
    targetMemoryRoot: resolveMemoryRoot(runtime, root),
    expiresOn,
    resources: [],
    conflicts: [],
  };
  const action = existsSync(targetPath)
    ? transferMatchesExisting(root, taskId, brief) &&
      hasCompletedTransfer(runtime.stateRoot, proposal, taskId)
      ? 'already-present'
      : 'conflict'
    : 'transfer';
  return {
    proposal: {
      path: source.path,
      role: source.role,
      sourceDigest: source.sha256,
      action,
      targetPath,
      targetTaskId: taskId,
    },
    ...(action === 'conflict'
      ? { conflict: { path: targetPath, reasonCode: 'task-target-conflict' } }
      : { transfer: { brief, taskId, action } }),
  };
}

function planDocumentResource(source: BackupResourceContent, memoryRoot: string): PlannedResource {
  const targetPath =
    source.role === 'sensitive-history'
      ? join(memoryRoot, sensitiveArchivePath(source.path))
      : join(memoryRoot, source.path);
  const content =
    source.role === 'sensitive-history'
      ? updateFrontmatter(source.content, { status: 'archived' })
      : source.content;
  const planned = fileAction(memoryRoot, targetPath, content);
  return {
    proposal: {
      path: source.path,
      role: source.role,
      sourceDigest: source.sha256,
      action: planned.action,
      targetPath,
    },
    ...(planned.action === 'create' && planned.path && planned.content !== undefined
      ? { entry: { path: planned.path, content: planned.content } }
      : {}),
    ...(planned.action === 'conflict'
      ? { conflict: { path: targetPath, reasonCode: 'target-content-conflict' } }
      : {}),
    ...(source.role === 'durable' ? { durable: { source, targetPath } } : {}),
  };
}

function identityConflicts(
  runtime: Runtime,
  inspected: InspectedBackup,
  root: string,
): BackupRestoreProposal['conflicts'] {
  const binding = readProjectBinding(runtime.stateRoot, root);
  if (binding) {
    return binding.projectId === inspected.manifest.project.projectId
      ? []
      : [{ path: root, reasonCode: 'project-identity-conflict' }];
  }
  const candidate = findIdentityByAliases(
    runtime.stateRoot,
    inspected.manifest.project.remoteAliases,
  );
  return candidate && candidate.projectId !== inspected.manifest.project.projectId
    ? [{ path: root, reasonCode: 'remote-alias-conflict' }]
    : [];
}

export function planProjectBackupRestoreDetailed({
  runtime,
  bundleRoot,
  projectRoot,
}: {
  runtime: Runtime;
  bundleRoot: string;
  projectRoot: string;
}): DetailedRestorePlan {
  const inspected = inspectProjectBackup(bundleRoot);
  const root = resolveProjectRoot(projectRoot);
  const memoryRoot = resolveMemoryRoot(runtime, root);
  const expiresOn = calendarDate(runtime);
  const conflicts = identityConflicts(runtime, inspected, root);
  const planned = inspected.resources.map((source) =>
    source.role === 'transfer-brief'
      ? planTransferResource(runtime, source, root, inspected, expiresOn)
      : planDocumentResource(source, memoryRoot),
  );
  const proposal: BackupRestoreProposal = {
    schemaVersion: 1,
    action: 'restore',
    proposalId: '',
    bundleId: inspected.manifest.bundleId,
    bundleDigest: inspected.manifest.bundleDigest,
    sourceDigest: inspected.manifest.sourceDigest,
    sourceProjectId: inspected.manifest.project.projectId,
    targetProjectRoot: root,
    targetMemoryRoot: memoryRoot,
    expiresOn,
    resources: planned.map((resource) => resource.proposal),
    conflicts: [...conflicts, ...planned.flatMap((resource) => resource.conflict ?? [])],
  };
  proposal.proposalId = sha256Text(
    JSON.stringify({
      schemaVersion: proposal.schemaVersion,
      action: proposal.action,
      bundleDigest: proposal.bundleDigest,
      sourceProjectId: proposal.sourceProjectId,
      targetProjectRoot: proposal.targetProjectRoot,
      expiresOn: proposal.expiresOn,
      resources: proposal.resources,
      conflicts: proposal.conflicts,
    }),
  );
  return {
    proposal,
    inspected,
    entries: planned.flatMap((resource) => resource.entry ?? []),
    durable: planned.flatMap((resource) => resource.durable ?? []),
    transfers: planned.flatMap((resource) => resource.transfer ?? []),
  };
}

export function restoredMemoryReference(memoryRoot: string, path: string): string {
  return `memory:${memoryReference(memoryRoot, path)}`;
}
