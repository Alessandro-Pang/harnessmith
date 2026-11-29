import type { Command } from 'commander';
import {
  backupExportCommand,
  backupExportGlobalCommand,
  backupInspectCommand,
  backupRestoreCommand,
} from '../commands/backup/backup.js';
import type { Io, Runtime } from '../types.js';
import { registerBackupForgetCommands } from './backup-forget.js';
import { registerGitBackupCommands } from './backup-git.js';
import { registerBackupSyncCommands } from './backup-sync.js';
import type { CommandRunner } from './types.js';

export function registerBackupCommands(
  program: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  const backup = program
    .command('backup')
    .description('export, inspect, sync, restore and forget portable memory backups');
  backup
    .command('export <project>')
    .description('create a create-only schema 2 project backup bundle')
    .requiredOption('--output <directory>', 'new backup bundle directory')
    .option('--profile <profile>', 'durable or full', 'durable')
    .option('--include-sensitive', 'allow explicitly selected sensitive history')
    .option('--json', 'write the backup manifest as JSON')
    .action(
      run(
        (
          project: string,
          options: { output: string; profile: string; includeSensitive?: boolean; json?: boolean },
        ) => backupExportCommand(runtime, { project, ...options }, io),
      ),
    );
  backup
    .command('export-global')
    .description('create an independent global bundle (shared findings; profile opt-in)')
    .requiredOption('--output <directory>', 'new backup bundle directory')
    .option('--profile <profile>', 'durable or full', 'durable')
    .option('--include-profile', 'explicitly include current profile entries')
    .option('--include-sensitive', 'allow explicitly selected sensitive global history')
    .option('--json', 'write the backup manifest as JSON')
    .action(
      run(
        (options: {
          output: string;
          profile: string;
          includeProfile?: boolean;
          includeSensitive?: boolean;
          json?: boolean;
        }) => backupExportGlobalCommand(runtime, { ...options }, io),
      ),
    );
  backup
    .command('inspect <bundle>')
    .description('validate a backup bundle without changing state')
    .option('--json', 'write the validated manifest as JSON')
    .action(
      run((bundle: string, options: { json?: boolean }) =>
        backupInspectCommand(runtime, { bundle, ...options }, io),
      ),
    );
  backup
    .command('restore [bundle]')
    .description('create or apply a project or global restore proposal')
    .option('--project <path>', 'target project path')
    .option('--global', 'restore a global bundle into the global memory root')
    .option('--from <url>', 'fetch a bundle from a Git backup remote')
    .option('--device <id>', 'device identity for a Git backup ref')
    .option('--proposal <id>', 'proposal to apply')
    .option('-y, --yes', 'apply the proposal')
    .option('--json', 'write the proposal or restore result as JSON')
    .action(
      run(
        (
          bundle: string | undefined,
          options: {
            from?: string;
            device?: string;
            project?: string;
            global?: boolean;
            proposal?: string;
            yes?: boolean;
            json?: boolean;
          },
        ) =>
          backupRestoreCommand(
            runtime,
            { ...options, ...(bundle === undefined ? {} : { bundle }) },
            io,
          ),
      ),
    );
  registerGitBackupCommands(backup, runtime, io, run);
  registerBackupSyncCommands(backup, runtime, io, run);
  registerBackupForgetCommands(backup, runtime, io, run);
}
