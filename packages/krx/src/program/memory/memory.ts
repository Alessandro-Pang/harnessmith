import type { Command } from 'commander';
import { memoryCheck, memoryList, memorySearch } from '../../commands/memory/memory.js';
import { memoryMaintenance } from '../../commands/memory/memory-maintenance.js';
import { memoryRecoverList, memoryRepairPlan } from '../../commands/memory/memory-repair.js';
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
import { addScopeFlags, type ScopeFlagOptions } from './memory-scope-flags.js';
import { registerMemoryStorageCommands } from './memory-store-commands.js';

function registerMemoryIndexCommands(
  memory: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  addScopeFlags(
    memory
      .command('list [scope]')
      .description('list memory documents')
      .option('--limit <n>', 'maximum documents returned (1-256)', '256')
      .option('--cursor <token>', 'keyset cursor from a previous nextCursor')
      .option('--json', 'write the document index as JSON'),
  ).action(
    run(
      (
        scope: string | undefined,
        options: ScopeFlagOptions & { json?: boolean; limit?: string; cursor?: string },
      ) =>
        memoryList(runtime, scope, io, {
          ...(options.json === undefined ? {} : { json: options.json }),
          ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
          ...(options.global === undefined ? {} : { global: options.global }),
          ...(options.project === undefined ? {} : { project: options.project }),
          limit: Number(options.limit ?? 256),
        }),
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
  addScopeFlags(
    memory
      .command('check [scope]')
      .description('validate the managed schema 2 storage, bodies, and derived Core')
      .option('--indexed', 'require active memory to be reachable from an index')
      .option('--json', 'write the validation result as JSON'),
  ).action(
    run(
      (
        scope: string | undefined,
        options: ScopeFlagOptions & { indexed?: boolean; json?: boolean },
      ) => memoryCheck(runtime, scope, io, options),
    ),
  );
}

function registerMemoryReportCommands(
  memory: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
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
      run((scope: string, options: CurationCommandOptions) => {
        const report = memoryCuration(runtime, scope, options, io);
        // A failed or partial apply is not a successful batch: automation must see it.
        return report.mode === 'applied' && report.status !== 'passed' ? 1 : 0;
      }),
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
  addScopeFlags(
    memory
      .command('maintain [scope]')
      .description('report typed Memory maintenance candidates and audit coverage')
      .option('--json', 'write the report as JSON'),
  ).action(
    run((scope: string | undefined, options: ScopeFlagOptions & { json?: boolean }) =>
      memoryMaintenance(runtime, scope, options, io),
    ),
  );
  addScopeFlags(
    memory
      .command('repair-plan [scope]')
      .description('read-only reversible repair plan for missing bodies, digest drift, pending ops')
      .option('--json', 'write the repair plan as JSON'),
  ).action(
    run((scope: string | undefined, options: ScopeFlagOptions & { json?: boolean }) =>
      memoryRepairPlan(runtime, scope, io, options),
    ),
  );
  addScopeFlags(
    memory
      .command('recover-list [scope]')
      .description('read-only list of recorded storage operations recoverable via memory recover')
      .option('--json', 'write the operation list as JSON'),
  ).action(
    run((scope: string | undefined, options: ScopeFlagOptions & { json?: boolean }) =>
      memoryRecoverList(runtime, scope, io, options),
    ),
  );
}

export function registerMemoryCommands(
  program: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  const memory = program.command('memory').description('inspect the schema 2 Memory store');
  registerMemoryIndexCommands(memory, runtime, io, run);
  registerMemoryReportCommands(memory, runtime, io, run);
  registerMemoryCaptureEligibilityCommand(memory, io, run);
  registerMemoryCandidateDiscoveryCommand(memory, io, run);
  registerMemoryStorageCommands(memory, runtime, io, run);
  registerMemoryVerificationCommands(memory, runtime, io, run);
  registerMemoryMutationCommands(memory, runtime, io, run);
  registerMemoryAutopilotCommands(memory, runtime, io, run);
}
