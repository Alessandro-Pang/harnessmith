import type { Command } from 'commander';
import {
  backupExportCommand,
  backupInspectCommand,
  backupRestoreCommand,
} from '../commands/backup/backup.js';
import type { Io, Runtime } from '../types.js';
import type { CommandRunner } from './types.js';

export function registerBackupCommands(
  program: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  const backup = program
    .command('backup')
    .description('export, inspect, and restore project memory backups');
  backup
    .command('export <project>')
    .description('create a create-only project backup bundle')
    .requiredOption('--output <directory>', 'new backup bundle directory')
    .option('--profile <profile>', 'durable or full', 'durable')
    .option('--include-sensitive', 'allow explicitly selected original history')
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
    .command('inspect <bundle>')
    .description('validate a backup bundle without changing state')
    .option('--json', 'write the validated manifest as JSON')
    .action(
      run((bundle: string, options: { json?: boolean }) =>
        backupInspectCommand(runtime, { bundle, ...options }, io),
      ),
    );
  backup
    .command('restore <bundle>')
    .description('create or apply a project restore proposal')
    .requiredOption('--project <path>', 'target project path')
    .option('--proposal <id>', 'proposal to apply')
    .option('-y, --yes', 'apply the proposal')
    .option('--json', 'write the proposal or restore result as JSON')
    .action(
      run(
        (
          bundle: string,
          options: { project: string; proposal?: string; yes?: boolean; json?: boolean },
        ) => backupRestoreCommand(runtime, { bundle, ...options }, io),
      ),
    );
}
