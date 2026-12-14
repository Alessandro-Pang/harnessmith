import { type Command, Option } from 'commander';
import { initTask } from '../../commands/task/task.js';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Io, Runtime } from '../../types.js';
import type { CommandRunner } from '../types.js';
import { collect, type TaskCliOptions } from './task-options.js';

export function registerTaskInitCommand(
  task: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  task
    .command('init')
    .description('create a task ledger')
    .option('--project <path>', 'project path', process.cwd())
    .option('--id <id>', 'task identifier')
    .requiredOption('--objective <text>', 'task objective')
    .addOption(
      new Option(
        '--accept <criterion>',
        'acceptance criterion (text or {description,verifier} JSON)',
      )
        .argParser(collect)
        .default([] as string[]),
    )
    .addOption(
      new Option('--blocked-by <id>', 'blocking task dependency')
        .argParser(collect)
        .default([] as string[]),
    )
    .option('--next <text>', 'next action', '')
    .option('--yes', 'acknowledge binding a non-executing file/diff verifier')
    .option('--json', 'write machine-readable JSON')
    .action(
      run((options: TaskCliOptions) => {
        assertRuntimeCanMutate(runtime);
        return initTask(
          runtime,
          {
            ...options,
            acknowledgeVerifier: Boolean(options.yes),
            ...(options.next === undefined ? {} : { nextAction: options.next }),
            ...(options.accept === undefined ? {} : { acceptance: options.accept }),
            blockedBy: options.blockedBy ?? [],
          },
          io,
        );
      }),
    );
}
