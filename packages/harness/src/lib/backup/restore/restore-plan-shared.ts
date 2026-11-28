import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertSafePath } from '@harnessmith/shared/filesystem/path';
import type { Runtime } from '../../../types.js';
import {
  findIdentityByAliases,
  readProjectBinding,
} from '../../memory/project/project-registry-files.js';
import type { BackupResourceContent, InspectedBackup } from '../bundle/backup-contract.js';
import type { TaskTransferBrief } from '../bundle/task-transfer.js';

type RestoreAction = 'create' | 'already-present' | 'conflict' | 'transfer';

export interface RestoreResourceProposal {
  path: string;
  role: string;
  sourceDigest: string;
  action: RestoreAction;
  targetPath: string;
  targetTaskId?: string;
}

export interface RestoreTransferPlan {
  brief: TaskTransferBrief;
  taskId: string;
  action: 'already-present' | 'transfer';
}

export interface PlannedResource {
  proposal: RestoreResourceProposal;
  entry?: { path: string; content: string };
  durable?: { source: BackupResourceContent; targetPath: string };
  transfer?: RestoreTransferPlan;
  handoff?: { path: string; content: string; title: string; taskId: string };
  conflict?: { path: string; reasonCode: string };
}

export function fileAction(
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

export function identityConflicts(
  runtime: Runtime,
  inspected: InspectedBackup,
  root: string,
): Array<{ path: string; reasonCode: string }> {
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

function normalizedTargetKey(targetPath: string): string {
  return resolve(targetPath).normalize('NFC').toLowerCase();
}

export function rejectDuplicateTargets(planned: PlannedResource[]): void {
  const byTarget = new Map<string, PlannedResource[]>();
  for (const resource of planned) {
    const key = normalizedTargetKey(resource.proposal.targetPath);
    const group = byTarget.get(key) ?? [];
    group.push(resource);
    byTarget.set(key, group);
  }
  for (const group of byTarget.values()) {
    if (group.length < 2) continue;
    for (const resource of group) {
      resource.proposal.action = 'conflict';
      delete resource.entry;
      delete resource.durable;
      delete resource.transfer;
      delete resource.handoff;
      resource.conflict = {
        path: resource.proposal.targetPath,
        reasonCode: 'duplicate-target-path',
      };
    }
  }
}
