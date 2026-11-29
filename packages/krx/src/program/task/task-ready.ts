import type { Command } from 'commander';
import { readyTasks } from '../../commands/task/task-dependencies.js';
import type { Io, Runtime } from '../../types.js';
import type { CommandRunner } from '../types.js';
import type { TaskCliOptions } from './task-options.js';

export function registerTaskReadyCommand(
  task: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  task
    .command('ready')
    .description('read-only derived query: open tasks whose blockers are all complete')
    .option('--project <path>', 'project path', process.cwd())
    .option('--json', 'write machine-readable JSON')
    .action(run((options: TaskCliOptions) => readyTasks(options, io, runtime)));
}
