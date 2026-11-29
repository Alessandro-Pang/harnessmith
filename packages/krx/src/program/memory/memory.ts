import type { Command } from 'commander';
import { memoryCheck, memoryList, memorySearch } from '../../commands/memory/memory.js';
import { memoryMaintenance } from '../../commands/memory/memory-maintenance.js';
import { workflowRelations } from '../../commands/workflow/workflow-relations.js';
import type { CurationCommandOptions } from '../../lib/memory/curation/memory-curation-types.js';
import type { Io, Runtime } from '../../types.js';
import { addSearchOptions, type SearchCommandOptions } from '../search/search-options.js';
import type { CommandRunner } from '../types.js';
import { registerMemoryAutopilotCommands } from './memory-autopilot.js';
import { registerMemoryCandidateDiscoveryCommand } from './memory-candidate-discovery.js';
import { registerMemoryCaptureEligibilityCommand } from './memory-capture-eligibility.js';
import { memoryCuration } from './memory-curation-apply.js';
import {
  registerMemoryMutationCommands,
  registerMemoryVerificationCommands,
} from './memory-mutation-commands.js';
import { registerMemoryStorageCommands } from './memory-store-commands.js';

export function registerMemoryCommands(
  program: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  const memory = program.command('memory').description('inspect the schema 2 Memory store');
  memory
    .command('list [scope]')
    .description('list memory documents')
    .option('--json', 'write the document index as JSON')
    .action(
      run((scope: string = '.', options: { json?: boolean }) =>
        memoryList(runtime, scope, io, options),
      ),
    );
  addSearchOptions(
    memory
      .command('search <scope> <query...>')
      .description('search memory text with safe index fallback'),
  ).action(
    run((scope: string, query: string[], options: SearchCommandOptions) =>
      memorySearch(runtime, scope, query.join(' '), io, options),
    ),
  );
  memory
    .command('check [scope]')
    .description('validate the managed schema 2 storage, bodies, and derived Core')
    .option('--indexed', 'require active memory to be reachable from an index')
    .option('--json', 'write the validation result as JSON')
    .action(
      run((scope: string = '.', options: { indexed?: boolean; json?: boolean }) =>
        memoryCheck(runtime, scope, io, options),
      ),
    );
  memory
    .command('curate <scope>')
    .description('report proposal-first curation candidates for one task or workstream')
    .requiredOption('--task <id>', 'task id that scopes the report')
    .option('--workstream <id>', 'stable workstream id; defaults to the task id')
    .option(
      '--outcome <outcome>',
      'phase-complete, task-complete, workstream-complete, or user-cancel',
    )
    .option('--apply <proposal...>', 'apply one or more exact proposal ids')
    .option('--apply-file <path>', 'read bounded typed proposal selections from JSON')
    .option('--yes', 'confirm the selected typed curation actions')
    .option('--json', 'write a machine-readable curation report')
    .action(
      run((scope: string, options: CurationCommandOptions) =>
        memoryCuration(runtime, scope, options, io),
      ),
    );
  memory
    .command('relationships <scope>')
    .description('report Task, workstream, session, and Memory relationships')
    .option('--json', 'write a machine-readable relationship report')
    .action(
      run((scope: string, options: { json?: boolean }) =>
        workflowRelations(runtime, scope, options, io),
      ),
    );
  memory
    .command('maintain [scope]')
    .description('report typed Memory maintenance candidates and audit coverage')
    .option('--json', 'write the report as JSON')
    .action(
      run((scope: string = '.', options: { json?: boolean }) =>
        memoryMaintenance(runtime, scope, options, io),
      ),
    );
  registerMemoryCaptureEligibilityCommand(memory, io, run);
  registerMemoryCandidateDiscoveryCommand(memory, io, run);
  registerMemoryStorageCommands(memory, runtime, io, run);
  registerMemoryVerificationCommands(memory, runtime, io, run);
  registerMemoryMutationCommands(memory, runtime, io, run);
  registerMemoryAutopilotCommands(memory, runtime, io, run);
}
