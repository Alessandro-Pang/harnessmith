import type { Command } from 'commander';
import {
  listProfile,
  type ProfileOptions,
  type RemoveProfileOptions,
  reconcileProfile,
  removeProfileEntry,
  setProfileAutopilot,
} from '../../commands/memory/memory-profile.js';
import {
  type CommandPayloadSchema,
  executeCommandPayload,
  resolveCommandPayload,
} from '../../lib/filesystem/command/command-payload.js';
import type { Io, Runtime } from '../../types.js';
import type { CommandRunner } from '../types.js';
import { registerHandoffClaimCommands } from './memory-handoff-claims.js';

const reconcileProfilePayloadSchema = {
  fields: {
    key: 'string',
    conclusion: 'string',
    evidence: 'string',
    confidence: 'string',
    userDirected: 'boolean',
  },
  required: ['key', 'conclusion', 'evidence', 'confidence'],
} as const satisfies CommandPayloadSchema;

const forgetProfilePayloadSchema = {
  fields: { key: 'string' },
  required: ['key'],
} as const satisfies CommandPayloadSchema;

function registerProfileAutopilotCommands(
  memory: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  memory
    .command('profile-list')
    .description('read the current schema 2 profile without Markdown or side effects')
    .option('--json', 'write the current profile as JSON')
    .action(run((options: { json?: boolean }) => listProfile(runtime, options, io)));

  memory
    .command('reconcile-profile')
    .description('merge an explicit high-confidence cross-task preference into the profile')
    .option('--key <key>', 'stable profile dimension key')
    .option('--conclusion <text>', 'current conclusion')
    .option('--evidence <kind>', 'explicit')
    .option('--confidence <level>', 'high')
    .option('--user-directed', 'treat this explicit write as directly requested by the user')
    .option('--payload-file <path>', 'read domain options from a bounded JSON file')
    .option('--consume-payload-file', 'delete the unchanged payload after schema validation')
    .option('--json', 'write a machine-readable result')
    .action(
      run((options) => {
        const payload = resolveCommandPayload<ProfileOptions>(
          'memory reconcile-profile',
          options,
          reconcileProfilePayloadSchema,
        );
        return executeCommandPayload(payload, (resolved) =>
          reconcileProfile(runtime, resolved, io),
        );
      }),
    );

  memory
    .command('forget-profile')
    .description('remove one canonical profile entry by exact key')
    .option('--key <key>', 'stable profile dimension key')
    .option('--payload-file <path>', 'read domain options from a bounded JSON file')
    .option('--consume-payload-file', 'delete the unchanged payload after schema validation')
    .option('--json', 'write a machine-readable result')
    .action(
      run((options) => {
        const payload = resolveCommandPayload<RemoveProfileOptions>(
          'memory forget-profile',
          options,
          forgetProfilePayloadSchema,
        );
        return executeCommandPayload(payload, (resolved) =>
          removeProfileEntry(runtime, resolved, io),
        );
      }),
    );

  memory
    .command('profile-autopilot <action>')
    .description('pause or resume automatic canonical profile reconciliation')
    .option('--json', 'write a machine-readable result')
    .action(
      run((action: 'pause' | 'resume', options) => {
        if (!['pause', 'resume'].includes(action)) {
          throw new Error(`Invalid profile autopilot action: ${action}`);
        }
        return setProfileAutopilot(
          runtime,
          { state: action === 'pause' ? 'paused' : 'enabled', json: options.json },
          io,
        );
      }),
    );
}

export function registerMemoryAutopilotCommands(
  memory: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  // The legacy Markdown capture-input/finding/experience and handoff/close-handoff
  // commands were removed; `capture` and the schema 2 handoff claims replace them.
  registerHandoffClaimCommands(memory, runtime, io, run);
  registerProfileAutopilotCommands(memory, runtime, io, run);
}
