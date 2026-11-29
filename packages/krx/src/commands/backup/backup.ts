import type { BackupProfile } from '../../lib/backup/bundle/backup-contract.js';
import {
  exportGlobalBackup,
  exportProjectBackup,
  inspectProjectBackup,
} from '../../lib/backup/bundle/backup-export.js';
import {
  configureGitBackup,
  disableGitBackup,
  enableGitBackup,
  gitBackupStatus,
  runGitBackup,
} from '../../lib/backup/git/git-backup.js';
import { materializeGitBackup } from '../../lib/backup/git/git-backup-fetch.js';
import {
  applyGlobalBackupRestore,
  applyProjectBackupRestore,
  planGlobalBackupRestore,
  planProjectBackupRestore,
} from '../../lib/backup/restore/backup-restore.js';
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

export function backupExportGlobalCommand(
  runtime: Runtime,
  {
    output,
    profile,
    includeProfile = false,
    includeSensitive = false,
    json = false,
  }: {
    output: string;
    profile: string;
    includeProfile?: boolean;
    includeSensitive?: boolean;
    json?: boolean;
  },
  io: Io,
): void {
  if (profile !== 'durable' && profile !== 'full') {
    throw new Error(`Unsupported backup profile: ${profile}`);
  }
  const manifest = exportGlobalBackup({
    runtime,
    output,
    profile: profile as BackupProfile,
    includeProfile,
    includeSensitive,
  });
  print(io, json, manifest, `Exported ${manifest.resources.length} global resources to ${output}`);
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
    from,
    device,
    project,
    global = false,
    proposal,
    yes = false,
    json = false,
  }: {
    bundle?: string;
    from?: string;
    device?: string;
    project?: string;
    global?: boolean;
    proposal?: string;
    yes?: boolean;
    json?: boolean;
  },
  io: Io,
): void {
  if (Boolean(bundle) === Boolean(from)) {
    throw new Error('Restore requires exactly one bundle path or --from <git-url>');
  }
  if (from && !device) throw new Error('Git restore requires --device <id>');
  if (global && (project || from)) {
    throw new Error('Global restore takes a local bundle only; omit --project and --from');
  }
  if (!global && !project) throw new Error('Restore requires --project <path> or --global');
  const bundleRoot = from
    ? materializeGitBackup(runtime, { remoteUrl: from, deviceId: device as string }).root
    : (bundle as string);
  if (global) {
    if (proposal || yes) {
      if (!proposal || !yes)
        throw new Error('Restore apply requires both --proposal <id> and --yes');
      const result = applyGlobalBackupRestore({
        runtime,
        bundleRoot,
        proposalId: proposal,
      });
      print(io, json, result, `Restored ${result.importedPaths.length} global records`);
      return;
    }
    const plan = planGlobalBackupRestore({ runtime, bundleRoot });
    print(io, json, plan, `Global restore proposal: ${plan.proposalId}`);
    return;
  }
  if (proposal || yes) {
    if (!proposal || !yes) throw new Error('Restore apply requires both --proposal <id> and --yes');
    const result = applyProjectBackupRestore({
      runtime,
      bundleRoot,
      projectRoot: project as string,
      proposalId: proposal,
    });
    print(io, json, result, `Restored ${result.importedPaths.length} resources`);
    return;
  }
  const plan = planProjectBackupRestore({ runtime, bundleRoot, projectRoot: project as string });
  print(io, json, plan, `Restore proposal: ${plan.proposalId}`);
}

interface GitProjectOptions {
  project: string;
  json?: boolean;
}

export function backupRemoteSetCommand(
  runtime: Runtime,
  { url, project, json = false }: GitProjectOptions & { url: string },
  io: Io,
): void {
  const result = configureGitBackup(runtime, project, url);
  print(io, json, result, `Configured Git backup remote for ${result.projectId}`);
}

export function backupEnableCommand(
  runtime: Runtime,
  {
    project,
    profile = 'durable',
    includeSensitive = false,
    json = false,
  }: GitProjectOptions & { profile?: string; includeSensitive?: boolean },
  io: Io,
): void {
  if (profile !== 'durable' && profile !== 'full') {
    throw new Error(`Unsupported backup profile: ${profile}`);
  }
  const result = enableGitBackup(runtime, project, { profile, includeSensitive });
  print(io, json, result, `Enabled Git backup for ${result.projectId}`);
}

export function backupDisableCommand(
  runtime: Runtime,
  { project, json = false }: GitProjectOptions,
  io: Io,
): void {
  const result = disableGitBackup(runtime, project);
  print(io, json, result, `Disabled Git backup for ${result.projectId}`);
}

export function backupRunCommand(
  runtime: Runtime,
  { project, json = false }: GitProjectOptions,
  io: Io,
): void {
  const result = runGitBackup(runtime, project);
  print(io, json, result, `Git backup ${result.action}: ${result.ref}`);
}

export function backupStatusCommand(
  runtime: Runtime,
  { project, json = false }: GitProjectOptions,
  io: Io,
): void {
  const result = gitBackupStatus(runtime, project);
  print(io, json, result, `Git backup drift: ${result.drift}`);
}
