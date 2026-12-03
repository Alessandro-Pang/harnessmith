import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { containsHighConfidenceSecret } from '@kyrbis/shared/security/high-confidence-secret';
import { Command, Option } from 'commander';
import { doctor } from './commands/health/doctor.js';
import { health } from './commands/health/health.js';
import { initGlobal, initPersonal, initProject } from './commands/init.js';
import { inspectProject } from './commands/project/project.js';
import { contextSearch } from './commands/search/search.js';
import { validate } from './commands/validate.js';
import { runAutomaticGitBackupAfterCli } from './lib/backup/git/backup-auto.js';
import { registerAuditCommands } from './program/audit/audit.js';
import { registerBackupCommands } from './program/backup.js';
import { registerBootstrapCommand } from './program/bootstrap/bootstrap.js';
import { registerDocumentationCommands } from './program/documentation/documentation.js';
import { registerMemoryCommands } from './program/memory/memory.js';
import { registerProjectIdentityCommands } from './program/project-identity.js';
import { registerHostSignalCommands, registerReplayCommands } from './program/replay/replay.js';
import { registerRepositoryMapCommands } from './program/repository-map/repository-map.js';
import { addSearchOptions, type SearchCommandOptions } from './program/search/search-options.js';
import { registerTaskCommands } from './program/task/task.js';
import { registerToolsCommands } from './program/tools/tools.js';
import type { CommandRunner } from './program/types.js';
import { createRuntime } from './runtime.js';
import type { Io, Runtime } from './types.js';

interface JsonProjectOptions {
  json?: boolean;
  project?: string;
}

interface CoordinationOptions {
  coordinationKeys?: string;
}

function coordinationKeys(value: string | undefined): string[] {
  if (!value) return [];
  const keys = [...new Set(value.split(',').filter(Boolean))];
  if (keys.some((key) => !/^[0-9a-f]{64}\.[0-9a-f]{64}$/.test(key))) {
    throw new Error('Invalid internal coordination key');
  }
  return keys;
}

function addCoordinationOption(command: Command): Command {
  return command.addOption(
    new Option('--coordination-keys <keys>', 'internal parent-held lock keys').hideHelp(),
  );
}
function outputAdapter(io: Io) {
  return {
    writeOut: (value: string) => io.log(value.trimEnd()),
    writeErr: (value: string) => io.error(value.trimEnd()),
  };
}

const redactedCommandDiagnostic =
  'Command output redacted because it contains high-confidence secret material';

function redactingCommandIo(io: Io): Io {
  const emit = (operation: Io['log'], values: unknown[]) => {
    const containsSecret = values.some((value) =>
      containsHighConfidenceSecret(typeof value === 'string' ? value : String(value ?? '')),
    );
    if (containsSecret) operation.call(io, redactedCommandDiagnostic);
    else operation.call(io, ...values);
  };
  return {
    log: (message: unknown = '', ...optional: unknown[]) => emit(io.log, [message, ...optional]),
    error: (message: unknown = '', ...optional: unknown[]) =>
      emit(io.error, [message, ...optional]),
  };
}

interface HarnessManifest {
  harnessVersion: string;
  schemaVersion: number;
  memorySchemaVersion: number;
  node: string;
}

function registerCoreCommands(
  program: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
  manifest: HarnessManifest,
): void {
  registerBootstrapCommand(program, runtime, io, run);
  registerDocumentationCommands(program, runtime, io, run);
  program
    .command('version')
    .description('print the Harness version')
    .option('--json', 'write the version and schema compatibility contract as JSON')
    .action(
      run((options: { json?: boolean }) =>
        io.log(
          options.json
            ? JSON.stringify({
                version: 1,
                harnessVersion: manifest.harnessVersion,
                schemaVersion: manifest.schemaVersion,
                memorySchemaVersion: manifest.memorySchemaVersion,
                node: manifest.node,
              })
            : manifest.harnessVersion,
        ),
      ),
    );
  program
    .command('doctor')
    .description('check the Harness runtime and shared memory')
    .action(run(() => doctor(runtime, {}, io)));
  program
    .command('health')
    .description('aggregate runtime, installation, memory, and audit health')
    .option('--project <path>', 'include project memory health')
    .option('--json', 'write a machine-readable health report')
    .action(run((options: { project?: string; json?: boolean }) => health(runtime, options, io)));
  program
    .command('validate')
    .description('validate the installation and optional project')
    .option('--project <path>', 'project path')
    .option('--json', 'write machine-readable JSON')
    .action(run((options: JsonProjectOptions) => validate(runtime, options, io)));
  const project = program.command('project').description('inspect project context');
  project
    .command('inspect [path]')
    .description('inspect a project')
    .option('--json', 'write machine-readable JSON')
    .action(
      run((path: string = process.cwd(), options: { json?: boolean }) =>
        inspectProject(path, options, io, runtime),
      ),
    );
  registerProjectIdentityCommands(project, runtime, io, run);

  const init = program.command('init').description('initialize memory scaffolding');
  addCoordinationOption(
    init.command('global').description('initialize shared global memory'),
  ).action(
    run((options: CoordinationOptions) =>
      initGlobal(runtime, io, coordinationKeys(options.coordinationKeys)),
    ),
  );
  addCoordinationOption(
    init.command('personal').description('initialize the shared personal rules overlay'),
  ).action(
    run((options: CoordinationOptions) =>
      initPersonal(runtime, io, coordinationKeys(options.coordinationKeys)),
    ),
  );
  init
    .command('project [path]')
    .description('initialize central project memory')
    .option('--projection', 'also create the controlled .agent-docs root projection')
    .action(
      run((path = '.', options: { projection?: boolean }) =>
        initProject(runtime, path, io, { projection: Boolean(options.projection) }),
      ),
    );
}

export function createHarnessProgram(
  runtime: Runtime = createRuntime(),
  outputIo: Io = console,
  commandName = 'krx',
) {
  const io = redactingCommandIo(outputIo);
  let exitCode = 0;
  const run: CommandRunner =
    <TArgs extends unknown[]>(operation: (...args: TArgs) => unknown) =>
    (...args: TArgs): void => {
      try {
        const result = operation(...args);
        exitCode = typeof result === 'number' && Number.isInteger(result) ? result : 0;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (containsHighConfidenceSecret(message)) throw new Error(redactedCommandDiagnostic);
        throw error;
      }
    };
  const manifest = JSON.parse(
    readFileSync(join(runtime.harnessRoot, 'manifest.json'), 'utf8'),
  ) as HarnessManifest;
  const program = new Command()
    .name(commandName)
    .description('Personal Agent Harness runtime')
    .version(manifest.harnessVersion)
    .exitOverride()
    .showHelpAfterError()
    .showSuggestionAfterError()
    .configureHelp({ showGlobalOptions: true })
    .configureOutput(outputAdapter(io));

  registerCoreCommands(program, runtime, io, run, manifest);

  registerBackupCommands(program, runtime, io, run);
  registerAuditCommands(program, runtime, io, run);
  registerTaskCommands(program, runtime, io, run);
  registerToolsCommands(program, runtime, io, run);
  registerMemoryCommands(program, runtime, io, run);
  registerRepositoryMapCommands(program, runtime, io, run);
  registerReplayCommands(program, io, run);
  registerHostSignalCommands(program, runtime, io, run);

  addSearchOptions(
    program
      .command('search <query...>')
      .description('search routed Harness and project context with safe index fallback')
      .option('--project <path>', 'project path', process.cwd()),
  ).action(
    run((query: string[], options: SearchCommandOptions & { project: string }) =>
      contextSearch(runtime, query.join(' '), options.project, io, options),
    ),
  );

  return { program, exitCode: () => exitCode };
}

export function runCli(
  args: string[],
  {
    runtime,
    io = console,
    env = process.env,
    commandName = 'krx',
  }: { runtime?: Runtime; io?: Io; env?: NodeJS.ProcessEnv; commandName?: string } = {},
): number {
  const activeRuntime = runtime ?? createRuntime(env);
  const harness = createHarnessProgram(activeRuntime, io, commandName);
  try {
    harness.program.parse(args, { from: 'user' });
  } catch (error) {
    const commandError = error as Error & { code?: string; commanderHandled?: boolean };
    if (['commander.helpDisplayed', 'commander.version'].includes(commandError.code || ''))
      return 0;
    if (commandError.code?.startsWith('commander.')) commandError.commanderHandled = true;
    throw error;
  }
  const exitCode = harness.exitCode();
  if (exitCode === 0) runAutomaticGitBackupAfterCli(activeRuntime, args, io);
  return exitCode;
}
