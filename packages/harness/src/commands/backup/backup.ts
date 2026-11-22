import type { BackupProfile } from '../../lib/backup/backup-contract.js';
import { exportProjectBackup, inspectProjectBackup } from '../../lib/backup/backup-export.js';
import {
  applyProjectBackupRestore,
  planProjectBackupRestore,
} from '../../lib/backup/backup-restore.js';
import type { Io, Runtime } from '../../types.js';

function print(io: Io, json: boolean, value: unknown, text: string): void {
  io.log(json ? JSON.stringify(value) : text);
}

export function backupExportCommand(
  runtime: Runtime,
  {
    project,
    output,
    profile,
    includeSensitive = false,
    json = false,
  }: {
    project: string;
    output: string;
    profile: string;
    includeSensitive?: boolean;
    json?: boolean;
  },
  io: Io,
): void {
  if (profile !== 'durable' && profile !== 'full') {
    throw new Error(`Unsupported backup profile: ${profile}`);
  }
  const manifest = exportProjectBackup({
    runtime,
    projectRoot: project,
    output,
    profile: profile as BackupProfile,
    includeSensitive,
  });
  print(io, json, manifest, `Exported ${manifest.resources.length} resources to ${output}`);
}

export function backupInspectCommand(
  _runtime: Runtime,
  { bundle, json = false }: { bundle: string; json?: boolean },
  io: Io,
): void {
  const inspected = inspectProjectBackup(bundle);
  print(io, json, inspected.manifest, `Valid backup: ${inspected.manifest.bundleDigest}`);
}

export function backupRestoreCommand(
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
    if (!proposal || !yes) throw new Error('Restore apply requires both --proposal <id> and --yes');
    const result = applyProjectBackupRestore({
      runtime,
      bundleRoot: bundle,
      projectRoot: project,
      proposalId: proposal,
    });
    print(io, json, result, `Restored ${result.importedPaths.length} resources`);
    return;
  }
  const plan = planProjectBackupRestore({ runtime, bundleRoot: bundle, projectRoot: project });
  print(io, json, plan, `Restore proposal: ${plan.proposalId}`);
}
