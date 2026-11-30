import { type Command, Option } from 'commander';
import {
  acceptHandoffCommand,
  ackHandoffCommand,
  captureHandoffStorageCommand,
  offerHandoffCommand,
  releaseHandoffCommand,
} from '../../commands/memory/memory-handoff-claims.js';
import {
  type CommandPayloadSchema,
  executeCommandPayload,
  resolveCommandPayload,
} from '../../lib/filesystem/command/command-payload.js';
import type { HandoffStorageOptions } from '../../lib/memory/handoff/handoff-store.js';
import type { Io, Runtime } from '../../types.js';
import { collect } from '../task/task-options.js';
import type { CommandRunner } from '../types.js';

/** WP6 claim command registration; called from memory-autopilot.ts. */

interface ClaimOptions {
  session: string;
  generation: number;
  owner: string;
  claimId?: string;
  json?: boolean;
}

interface ReleaseOptions {
  session: string;
  generation: number;
  owner?: string;
  reset?: boolean;
  json?: boolean;
}

const handoffStoragePayloadSchema = {
  fields: {
    session: 'string',
    taskId: 'string',
    title: 'string',
    objective: 'string',
    completed: 'string',
    facts: 'string',
    decisions: 'string',
    verification: 'string',
    open: 'string',
    next: 'string',
    reason: 'string',
    status: 'string',
    scope: 'string[]',
    sourceRefs: 'string[]',
  },
  required: ['session', 'title', 'objective', 'completed', 'next', 'reason'],
  aliases: { sourceRef: 'sourceRefs' },
} as const satisfies CommandPayloadSchema;

function parseGeneration(value: string): number {
  const generation = Number(value);
  if (!Number.isSafeInteger(generation) || generation < 1) {
    throw new Error(`Invalid handoff generation: ${value}`);
  }
  return generation;
}

function registerOfferAcceptCommands(
  memory: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  memory
    .command('offer-handoff <scope>')
    .description(
      'list claimable handoffs without consuming them; identity/source/age/relevance only',
    )
    .option('--session <id>', 'restrict offers to one stable workstream identifier')
    .option('--json', 'write a machine-readable offer report')
    .action(
      run((scope: string, options: { session?: string; json?: boolean }) =>
        offerHandoffCommand(runtime, scope, options, io),
      ),
    );

  memory
    .command('accept-handoff <scope>')
    .description('atomically claim one handoff generation; the body is released only to the owner')
    .requiredOption('--session <id>', 'stable workstream identifier')
    .requiredOption('--generation <n>', 'handoff generation', parseGeneration)
    .requiredOption('--owner <session>', 'claiming session identity')
    .option('--claim-id <id>', 'stable claim id for idempotent re-fetch after a lost response')
    .option('--json', 'write a machine-readable accept result')
    .action(
      run((scope: string, options: ClaimOptions) =>
        acceptHandoffCommand(runtime, scope, options, io),
      ),
    );
}

function registerAckReleaseCommands(
  memory: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  memory
    .command('ack-handoff <scope>')
    .description('acknowledge a claimed handoff after the recovery context confirmed delivery')
    .requiredOption('--session <id>', 'stable workstream identifier')
    .requiredOption('--generation <n>', 'handoff generation', parseGeneration)
    .requiredOption('--owner <session>', 'owning session identity')
    .option('--claim-id <id>', 'exact stable claim id')
    .option('--json', 'write a machine-readable ack result')
    .action(
      run((scope: string, options: ClaimOptions) => ackHandoffCommand(runtime, scope, options, io)),
    );

  memory
    .command('release-handoff <scope>')
    .description(
      'manually release a claim; switching owners requires the matching owner or --reset',
    )
    .requiredOption('--session <id>', 'stable workstream identifier')
    .requiredOption('--generation <n>', 'handoff generation', parseGeneration)
    .option('--owner <session>', 'releasing session; must match the claim owner')
    .option('--reset', 'explicit manual reset when the owning session cannot release')
    .option('--json', 'write a machine-readable release result')
    .action(
      run((scope: string, options: ReleaseOptions) =>
        releaseHandoffCommand(runtime, scope, options, io),
      ),
    );
}

function registerCaptureHandoffCommand(
  memory: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  memory
    .command('capture-handoff <scope>')
    .description('write the claimable schema 2 handoff snapshot through the typed storage writer')
    .option('--session <id>', 'stable workstream identifier')
    .option('--task-id <id>', 'task ledger that owns the current next action')
    .option('--title <title>', 'handoff title')
    .option('--objective <objective>', 'current objective')
    .option('--completed <summary>', 'completed work summary')
    .option('--facts <summary>', 'confirmed recovery facts')
    .option('--decisions <summary>', 'current decisions worth carrying forward')
    .option('--verification <summary>', 'current verification evidence')
    .option('--open <summary>', 'current unresolved issues or risks')
    .option('--next <action>', 'single next action')
    .option('--reason <reason>', 'phase, compaction, multi-task, or manual')
    .option('--status <status>', 'active or blocked; omitted updates preserve current status')
    .addOption(new Option('--scope <path>', 'recovery scope; repeatable').argParser(collect))
    .addOption(
      new Option('--source-ref <reference>', 'source reference; repeatable').argParser(collect),
    )
    .option('--payload-file <path>', 'read domain options from a bounded JSON file')
    .option('--consume-payload-file', 'delete the unchanged payload after schema validation')
    .option('--json', 'write a machine-readable result')
    .action(
      run((scope: string, options) => {
        const payload = resolveCommandPayload<HandoffStorageOptions>(
          'memory capture-handoff',
          options,
          handoffStoragePayloadSchema,
        );
        return executeCommandPayload(payload, (resolved) =>
          captureHandoffStorageCommand(runtime, scope, resolved, io),
        );
      }),
    );
}

export function registerHandoffClaimCommands(
  memory: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  registerOfferAcceptCommands(memory, runtime, io, run);
  registerAckReleaseCommands(memory, runtime, io, run);
  registerCaptureHandoffCommand(memory, runtime, io, run);
}
