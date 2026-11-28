import type { Command } from 'commander';
import {
  backupDisableCommand,
  backupEnableCommand,
  backupRemoteSetCommand,
  backupRunCommand,
  backupStatusCommand,
} from '../commands/backup/backup.js';
import type { Io, Runtime } from '../types.js';
import type { CommandRunner } from './types.js';

export function registerGitBackupCommands(
  backup: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  const remote = backup.command('remote').description('configure the Git backup remote');
  remote
    .command('set <url>')
    .description('save a Git remote without enabling uploads')
    .requiredOption('--project <path>', 'project path')
    .option('--json', 'write the resulting device configuration as JSON')
    .action(
      run((url: string, options: { project: string; json?: boolean }) =>
        backupRemoteSetCommand(runtime, { url, ...options }, io),
      ),
    );
  backup
    .command('enable')
    .description('enable explicit Git backups for this project')
    .requiredOption('--project <path>', 'project path')
    .option('--profile <profile>', 'durable or full', 'durable')
    .option('--include-sensitive', 'allow explicitly selected original history')
    .option('--json', 'write the resulting device configuration as JSON')
    .action(
      run(
        (options: {
          project: string;
          profile: string;
          includeSensitive?: boolean;
          json?: boolean;
        }) => backupEnableCommand(runtime, { ...options }, io),
      ),
    );
  for (const [name, description, action] of [
    ['disable', 'disable Git backups without deleting history', backupDisableCommand],
    ['run', 'reconcile and upload the current project backup', backupRunCommand],
    ['status', 'report current source drift without network access', backupStatusCommand],
  ] as const) {
    backup
      .command(name)
      .description(description)
      .requiredOption('--project <path>', 'project path')
      .option('--json', 'write the result as JSON')
      .action(
        run((options: { project: string; json?: boolean }) => action(runtime, { ...options }, io)),
      );
  }
}
