import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertSafePath } from '@kyrbis/shared/filesystem/path';
import type { Runtime } from '../../../types.js';
import {
  findIdentityByAliases,
  readProjectBinding,
} from '../../memory/project/project-registry-files.js';
import type { BackupResourceContent, InspectedBackup } from '../bundle/backup-contract.js';
import type { TaskTransferBrief } from '../bundle/task-transfer.js';
import type { SyncControlsProposal } from '../sync/sync-contract.js';

/**
 * Revival disclosure per identity category (design §4.6): record namespaces need
 * covering record controls, profiles need non-empty profileControls. Returns the
 * disclosure string when the bundle cannot distinguish missing identities from
 * historical deletions, or null when controls cover the target identities.
 */
export function revivalDisclosureFor(
  records: ReadonlyArray<{ kind: 'record' | 'profile'; namespace: string | null }>,
  controls: SyncControlsProposal | null,
): string | null {
  const recordNamespaces = new Set<string>();
  let hasProfiles = false;
  for (const record of records) {
    if (record.kind === 'profile') hasProfiles = true;
    else if (record.namespace) recordNamespaces.add(record.namespace);
  }
  const controlsCoverTarget =
    controls !== null &&
    (recordNamespaces.size === 0 ||
      (controls.entries.length > 0 &&
        [...recordNamespaces].every((n) => controls.entries.some((e) => e.namespace === n)))) &&
    (!hasProfiles || controls.profileEntries.length > 0);
  return controlsCoverTarget
    ? null
    : '无法识别旧备份复活风险：bundle 未携带覆盖目标身份的 deletion controls，缺失身份无法与历史删除区分。';
}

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
  const project = inspected.manifest.project;
  if (!project) return [];
  const binding = readProjectBinding(runtime.stateRoot, root);
  if (binding) {
    return binding.projectId === project.projectId
      ? []
      : [{ path: root, reasonCode: 'project-identity-conflict' }];
  }
  const candidate = findIdentityByAliases(runtime.stateRoot, project.remoteAliases);
  return candidate && candidate.projectId !== project.projectId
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
