import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { assertSafePath } from '../filesystem/safe-path.js';
import type { BackupResourceContent } from './backup-contract.js';
import type { TaskTransferBrief } from './task-transfer.js';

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
