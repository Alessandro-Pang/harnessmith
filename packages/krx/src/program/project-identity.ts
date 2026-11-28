import type { Command } from 'commander';
import {
  projectBindCommand,
  projectListCommand,
  projectReconcileCommand,
  projectStatusCommand,
} from '../commands/project/project-identity.js';
import type { Io, Runtime } from '../types.js';
import { registerProjectCentralCommands } from './project-central.js';
import type { CommandRunner } from './types.js';

export function registerProjectIdentityCommands(
  project: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  project
    .command('list')
    .description('list local project bindings')
    .option('--json', 'write local bindings as JSON')
    .action(
      run((options: { json?: boolean }) => projectListCommand(runtime, Boolean(options.json), io)),
    );
  project
    .command('status')
    .description('show the current project association')
    .option('--project <path>', 'project path', process.cwd())
    .option('--json', 'write the association as JSON')
    .action(
      run((options: { project: string; json?: boolean }) =>
        projectStatusCommand(runtime, options, io),
      ),
    );
  project
    .command('bind <projectId>')
    .description('bind this checkout to a known project identity')
    .option('--project <path>', 'project path', process.cwd())
    .option('--json', 'write the new binding as JSON')
    .action(
      run((projectId: string, options: { project: string; json?: boolean }) =>
        projectBindCommand(runtime, { projectId, ...options }, io),
      ),
    );
  project
    .command('reconcile')
    .description('propose or apply unique remote-to-project associations')
    .requiredOption('--roots <paths...>', 'project discovery roots, comma separated when needed')
    .option('--proposal <id>', 'reconcile proposal to apply')
    .option('-y, --yes', 'apply the proposal')
    .option('--json', 'write the proposal or apply result as JSON')
    .action(
      run((options: { roots: string[]; proposal?: string; yes?: boolean; json?: boolean }) =>
        projectReconcileCommand(
          runtime,
          {
            ...options,
            roots: options.roots.flatMap((root) => root.split(',')),
          },
          io,
        ),
      ),
    );
  registerProjectCentralCommands(project, runtime, io, run);
}
