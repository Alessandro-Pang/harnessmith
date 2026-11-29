import type { Command } from 'commander';
import { backupForgetApplyCommand, backupForgetPlanCommand } from '../commands/backup/forget.js';
import type { Io, Runtime } from '../types.js';
import type { CommandRunner } from './types.js';

export function registerBackupForgetCommands(
  backup: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  const forget = backup
    .command('forget')
    .description('plan or explicitly apply privacy erasure of memory targets');
  forget
    .command('plan')
    .description('read-only enumeration of every target artifact and unerasable copy')
    .option('--project <path>', 'project scope; omit for global')
    .option('--memory-id <ids>', 'comma-separated memoryIds')
    .option('--profile-key <keys>', 'comma-separated global profile keys')
    .option('--json', 'write the forget plan as JSON')
    .action(
      run((options: { project?: string; memoryId?: string; profileKey?: string; json?: boolean }) =>
        backupForgetPlanCommand(runtime, { ...options }, io),
      ),
    );
  forget
    .command('apply')
    .description('apply a forget proposal; retains authorized tombstones')
    .option('--project <path>', 'project scope; omit for global')
    .option('--memory-id <ids>', 'comma-separated memoryIds')
    .option('--profile-key <keys>', 'comma-separated global profile keys')
    .requiredOption('--proposal <id>', 'forget proposal to apply')
    .requiredOption('-y, --yes', 'confirm explicit erasure')
    .option('--json', 'write the forget result as JSON')
    .action(
      run(
        (options: {
          project?: string;
          memoryId?: string;
          profileKey?: string;
          proposal: string;
          yes: boolean;
          json?: boolean;
        }) => backupForgetApplyCommand(runtime, { ...options }, io),
      ),
    );
}
