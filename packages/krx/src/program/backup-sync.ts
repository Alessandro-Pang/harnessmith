import type { Command } from 'commander';
import { backupSyncCommand, backupSyncGlobalCommand } from '../commands/backup/sync.js';
import type { Io, Runtime } from '../types.js';
import type { CommandRunner } from './types.js';

export function registerBackupSyncCommands(
  backup: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  backup
    .command('sync <bundle>')
    .description('stage and apply schema 2 memory records from a local project bundle')
    .requiredOption('--project <path>', 'target project path')
    .option('--proposal <id>', 'proposal to apply')
    .option('-y, --yes', 'apply the proposal')
    .option('--json', 'write the proposal or sync result as JSON')
    .action(
      run(
        (
          bundle: string,
          options: { project: string; proposal?: string; yes?: boolean; json?: boolean },
        ) => backupSyncCommand(runtime, { bundle, ...options }, io),
      ),
    );
  backup
    .command('sync-global <bundle>')
    .description('stage and apply schema 2 records from an independent global bundle')
    .option('--proposal <id>', 'proposal to apply')
    .option('-y, --yes', 'apply the proposal')
    .option('--json', 'write the proposal or sync result as JSON')
    .action(
      run((bundle: string, options: { proposal?: string; yes?: boolean; json?: boolean }) =>
        backupSyncGlobalCommand(runtime, { bundle, ...options }, io),
      ),
    );
}
