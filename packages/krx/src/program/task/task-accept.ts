import type { Command } from 'commander';
import { updateAcceptance } from '../../commands/task/task-acceptance.js';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { AcceptanceStatus, Io, Runtime } from '../../types.js';
import type { CommandRunner } from '../types.js';
import { type TaskCliOptions, taskOptions } from './task-options.js';

export function registerTaskAcceptanceCommand(
  task: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  taskOptions(task.command('accept').description('update an acceptance criterion'), {
    acceptance: true,
  })
    .option('--verifier <json>', 'pre-bind the mechanical verifier {kind,command,args,scopes}')
    .option('--description <text>', 'change the criterion description (invalidates old evidence)')
    .option('--yes', 'acknowledge binding a non-executing file/diff verifier')
    .action(
      run((options: TaskCliOptions) => {
        assertRuntimeCanMutate(runtime);
        const { status, ...taskOptions } = options;
        return updateAcceptance(
          {
            ...taskOptions,
            acknowledgeVerifier: Boolean(options.yes),
            ...(status === undefined ? {} : { status: status as AcceptanceStatus }),
          },
          io,
          runtime,
        );
      }),
    );
}
