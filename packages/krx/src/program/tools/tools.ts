import { type Command, Option } from 'commander';
import {
  checkTools,
  listToolCapabilities,
  listTools,
  recordTool,
  refreshTools,
  selectTool,
  type ToolBaseOptions,
  type ToolRecordOptions,
} from '../../commands/tools/tools.js';
import type { Io, Runtime } from '../../types.js';
import type { CommandRunner } from '../types.js';

function sharedOptions(command: Command): Command {
  return command
    .option('--project <path>', 'project path', process.cwd())
    .option('--execution <id>', 'execution environment identifier', 'local')
    .option('--host <id>', 'host identifier for host-scoped evidence')
    .option('--evidence <path>', 'bounded current host evidence JSON')
    .option('--limit <count>', 'maximum candidates', (value) => Number(value))
    .option('--json', 'write machine-readable JSON');
}

function toolOptions<T extends { project: string; execution: string; evidence?: string }>(
  options: T,
): Omit<T, 'project' | 'execution' | 'evidence'> & ToolBaseOptions {
  const { project, execution, evidence, ...rest } = options;
  return {
    ...rest,
    projectRoot: project,
    executionId: execution,
    ...(evidence === undefined ? {} : { evidenceFile: evidence }),
  };
}

function registerCapabilitiesCommand(
  tools: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  tools
    .command('capabilities [capability]')
    .description('list legal capability id/goal/probe entries from the tool catalog')
    .option('--json', 'write machine-readable JSON')
    .action(
      run((capability: string | undefined, options: { json?: boolean }) =>
        listToolCapabilities(
          runtime,
          {
            ...(capability === undefined ? {} : { capability }),
            ...(options.json === undefined ? {} : { json: options.json }),
          },
          io,
        ),
      ),
    );
}

export function registerToolsCommands(
  program: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  const tools = program.command('tools').description('inspect, select, and reconcile local tools');

  registerCapabilitiesCommand(tools, runtime, io, run);

  sharedOptions(tools.command('list').description('list current inventory without probing'))
    .option('--all', 'include missing, degraded, blocked, and unknown records')
    .action(
      run((options: ToolBaseOptions & { project: string; execution: string; all?: boolean }) =>
        listTools(runtime, toolOptions(options), io),
      ),
    );

  sharedOptions(
    tools
      .command('select <capability>')
      .description('select a bounded candidate from current inventory'),
  ).action(
    run((capability: string, options: ToolBaseOptions & { project: string; execution: string }) =>
      selectTool(runtime, { ...toolOptions(options), capability }, io),
    ),
  );

  sharedOptions(
    tools
      .command('check [capability]')
      .description('probe current evidence without writing inventory'),
  ).action(
    run(
      (
        capability: string | undefined,
        options: ToolBaseOptions & { project: string; execution: string },
      ) =>
        checkTools(
          runtime,
          { ...toolOptions(options), ...(capability === undefined ? {} : { capability }) },
          io,
        ),
    ),
  );

  sharedOptions(
    tools.command('refresh [capability]').description('reconcile current evidence with inventory'),
  )
    .option('--apply', 'apply the proposal with an exclusive lock and atomic write')
    .action(
      run(
        (
          capability: string | undefined,
          options: ToolBaseOptions & { project: string; execution: string; apply?: boolean },
        ) =>
          refreshTools(
            runtime,
            {
              ...toolOptions(options),
              ...(capability === undefined ? {} : { capability }),
              apply: options.apply === true,
            },
            io,
          ),
      ),
    );

  sharedOptions(tools.command('record <id>').description('record one user-observed tool result'))
    .requiredOption('--capabilities <ids...>', 'capability ids')
    .requiredOption('--status <status>', 'detected, verified, missing, or degraded')
    .addOption(new Option('--kind <kind>', 'tool kind'))
    .addOption(new Option('--command <command>', 'invocation command'))
    .addOption(new Option('--scope <scope>', 'machine, project, or host'))
    .action(
      run(
        (
          id: string,
          options: Omit<ToolRecordOptions, 'projectRoot'> & { project: string; execution: string },
        ) => recordTool(runtime, { ...toolOptions(options), id }, io),
      ),
    );
}
