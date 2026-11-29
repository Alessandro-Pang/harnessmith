import { type Command, Option } from 'commander';
import { dependTask } from '../../commands/task/task-dependencies.js';
import { assertRuntimeCanMutate } from '../../runtime.js';
import type { Io, Runtime } from '../../types.js';
import type { CommandRunner } from '../types.js';
import { collect, type TaskCliOptions } from './task-options.js';

export function registerTaskDependCommand(
  task: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  task
    .command('depend')
    .description('set task dependencies (blockedBy); missing/self/cyclic/cross-project fail closed')
    .option('--project <path>', 'project path', process.cwd())
    .requiredOption('--id <id>', 'task identifier')
    .addOption(
      new Option('--blocked-by <id>', 'blocking task dependency (repeatable; none clears)')
        .argParser(collect)
        .default([] as string[]),
    )
    .option('--json', 'write machine-readable JSON')
    .action(
      run((options: TaskCliOptions) => {
        assertRuntimeCanMutate(runtime);
        return dependTask({ ...options, blockedBy: options.blockedBy ?? [] }, io, runtime);
      }),
    );
}
