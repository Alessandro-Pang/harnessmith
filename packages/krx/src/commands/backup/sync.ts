import {
  applyGlobalBackupSync,
  applyProjectBackupSync,
  planGlobalBackupSync,
  planProjectBackupSync,
} from '../../lib/backup/sync/index.js';
import type { Io, Runtime } from '../../types.js';

function print(io: Io, json: boolean, value: unknown, text: string): void {
  io.log(json ? JSON.stringify(value) : text);
}

export function backupSyncCommand(
  runtime: Runtime,
  {
    bundle,
    project,
    proposal,
    yes = false,
    json = false,
  }: {
    bundle: string;
    project: string;
    proposal?: string;
    yes?: boolean;
    json?: boolean;
  },
  io: Io,
): void {
  if (proposal || yes) {
    if (!proposal || !yes) throw new Error('Sync apply requires both --proposal <id> and --yes');
    const result = applyProjectBackupSync({
      runtime,
      bundleRoot: bundle,
      projectRoot: project,
      proposalId: proposal,
    });
    print(
      io,
      json,
      result,
      result.status === 'complete'
        ? `Synced ${result.appliedKeys.length} memory records`
        : `Deletion controls applied; ${result.conflicts.length} record conflicts blocked apply`,
    );
    return;
  }
  const plan = planProjectBackupSync({ runtime, bundleRoot: bundle, projectRoot: project });
  print(io, json, plan, `Sync proposal: ${plan.proposalId}`);
}

export function backupSyncGlobalCommand(
  runtime: Runtime,
  {
    bundle,
    proposal,
    yes = false,
    json = false,
  }: {
    bundle: string;
    proposal?: string;
    yes?: boolean;
    json?: boolean;
  },
  io: Io,
): void {
  if (proposal || yes) {
    if (!proposal || !yes) throw new Error('Sync apply requires both --proposal <id> and --yes');
    const result = applyGlobalBackupSync({
      runtime,
      bundleRoot: bundle,
      proposalId: proposal,
    });
    print(
      io,
      json,
      result,
      result.status === 'complete'
        ? `Synced ${result.appliedKeys.length} global records`
        : `Deletion controls applied; ${result.conflicts.length} record conflicts blocked apply`,
    );
    return;
  }
  const plan = planGlobalBackupSync({ runtime, bundleRoot: bundle });
  print(io, json, plan, `Global sync proposal: ${plan.proposalId}`);
}
