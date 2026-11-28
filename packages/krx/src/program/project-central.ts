import type { Command } from 'commander';
import {
  projectMoveCommand,
  projectProjectionCommand,
  projectStoreInitCommand,
  projectVerifyCommand,
} from '../commands/project/project-central.js';
import type { Io, Runtime } from '../types.js';
import type { CommandRunner } from './types.js';

export function registerProjectCentralCommands(
  project: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  const store = project.command('store').description('manage central project Memory storage');
  store
    .command('init')
    .description('initialize the central project Memory store')
    .option('--json', 'write the store manifest as JSON')
    .action(
      run((options: { json?: boolean }) =>
        projectStoreInitCommand(runtime, Boolean(options.json), io),
      ),
    );
  project
    .command('move')
    .description('propose or apply an explicit checkout move and Task rebase')
    .requiredOption('--from <path>', 'current checkout path')
    .requiredOption('--to <path>', 'new checkout path')
    .option('--proposal <id>', 'move proposal to apply')
    .option('-y, --yes', 'apply the move')
    .option('--json', 'write the proposal or result as JSON')
    .action(
      run(
        (options: { from: string; to: string; proposal?: string; yes?: boolean; json?: boolean }) =>
          projectMoveCommand(runtime, { ...options }, io),
      ),
    );
  const projection = project.command('projection').description('manage a recorded root projection');
  for (const action of ['create', 'remove', 'status'] as const) {
    projection
      .command(action)
      .description(`${action} the recorded project Memory projection`)
      .requiredOption('--project <path>', 'project path')
      .option('-y, --yes', `confirm projection ${action}`)
      .option('--json', 'write the projection result as JSON')
      .action(
        run((options: { project: string; yes?: boolean; json?: boolean }) =>
          projectProjectionCommand(runtime, { action, ...options }, io),
        ),
      );
  }
  project
    .command('verify [path]')
    .description('verify the active project Memory context and root')
    .option('--json', 'write the verification result as JSON')
    .action(
      run((path: string | undefined, options: { json?: boolean }) =>
        projectVerifyCommand(runtime, { path: path ?? process.cwd(), ...options }, io),
      ),
    );
}
