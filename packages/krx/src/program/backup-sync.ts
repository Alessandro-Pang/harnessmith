import type { Command } from 'commander';
import { backupSyncCommand } from '../commands/backup/sync.js';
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
    .description('stage and apply typed durable memory from a local backup bundle')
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
}
