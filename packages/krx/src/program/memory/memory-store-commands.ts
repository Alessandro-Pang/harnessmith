import type { Command } from 'commander';
import { memoryCapture } from '../../commands/memory/memory-capture.js';
import { memorySharedWrite } from '../../commands/memory/memory-shared.js';
import { memoryStatusCommand } from '../../commands/memory/memory-status.js';
import { memoryRecover, memoryStorageInit } from '../../commands/memory/memory-storage.js';
import { readBoundedRegularFile } from '../../lib/filesystem/bounded-file.js';
import type { CommandPayloadSchema } from '../../lib/filesystem/command/command-payload.js';
import { commandPayloadHelp } from '../../lib/filesystem/command/command-payload-help.js';
import {
  capturePayloadHelp,
  parseCapturePayload,
} from '../../lib/memory/capture/capture-payload.js';
import { CliUsageError, parseMemoryScope } from '../../lib/memory/project/memory-scope.js';
import type { SharedWriteOptions } from '../../lib/memory/shared/global-shared-writer.js';
import type { MemoryRelevance } from '../../lib/memory/storage/memory-digest.js';
import type { Io, Runtime } from '../../types.js';
import type { CommandRunner } from '../types.js';
import { addScopeFlags, type ScopeFlagOptions } from './memory-scope-flags.js';

/** Help-only schema for the shared-write payload; validation stays typed below. */
const sharedWritePayloadSchema = {
  fields: {
    kind: 'string',
    title: 'string',
    conclusion: 'string',
    rationale: 'string',
    application: 'string',
    evidence: 'string[]',
    sourceRefs: 'string[]',
    sourceProject: 'string',
  },
  values: { kind: ['finding', 'experience'] },
  required: ['kind', 'title', 'conclusion', 'evidence', 'sourceRefs', 'sourceProject'],
} as const satisfies CommandPayloadSchema;

/** Schema 2 storage, verification and lifecycle mutation command registration. */
export function registerMemoryStorageCommands(
  memory: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  addScopeFlags(
    memory
      .command('status [scope]')
      .description('report bounded capture statistics and storage state')
      .option('--json', 'write the status report as JSON'),
  ).action(
    run((scope: string | undefined, options: ScopeFlagOptions & { json?: boolean }) =>
      memoryStatusCommand(runtime, scope, io, options),
    ),
  );
  addScopeFlags(
    memory
      .command('storage-init [scope]')
      .description('clean-install the schema 2 SQLite/Markdown layout for one Memory root')
      .option('--json', 'write the initialization result as JSON'),
  ).action(
    run((scope: string | undefined, options: ScopeFlagOptions & { json?: boolean }) =>
      memoryStorageInit(runtime, scope, io, options),
    ),
  );
  addScopeFlags(
    memory
      .command('recover [scope]')
      .description('explicitly recover one recorded storage operation')
      .requiredOption('--operation <id>', 'exact storage operation id')
      .option('--json', 'write the recovery outcome as JSON'),
  ).action(
    run(
      (
        scope: string | undefined,
        options: ScopeFlagOptions & { operation: string; json?: boolean },
      ) => memoryRecover(runtime, scope, options.operation, io, options),
    ),
  );
  addScopeFlags(
    memory
      .command('capture [scope]')
      .description('run the fixed discovery → eligibility → writer/proposal → check → event path')
      .requiredOption('--payload-file <path>', 'read bounded structured turn facts from JSON')
      .option('--json', 'write the capture result as JSON')
      .addHelpText('after', capturePayloadHelp()),
  ).action(
    run(
      (
        scope: string | undefined,
        options: ScopeFlagOptions & { payloadFile: string; json?: boolean },
      ) => {
        const result = memoryCapture(
          runtime,
          scope,
          parseCapturePayload(options.payloadFile),
          io,
          options,
        );
        // Failed candidates (secret/storage/authorization/...) must surface as a
        // non-zero process exit; proposed/skipped/no-candidate stay explicit 0.
        return result.candidates.some((candidate) => candidate.outcome === 'failed') ? 1 : 0;
      },
    ),
  );
  registerSharedWriteCommand(memory, runtime, io, run);
}

function registerSharedWriteCommand(
  memory: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  addScopeFlags(
    memory
      .command('shared-write')
      .description('explicitly write one global shared finding or experience')
      .requiredOption('--payload-file <path>', 'read the bounded shared record from JSON')
      .option('--json', 'write the result as JSON')
      .addHelpText(
        'after',
        commandPayloadHelp(
          sharedWritePayloadSchema,
          'finding requires rationale and application; evidence/sourceRefs are bounded single lines (<= 500 characters); optional relevance is { paths, workstreams, sessions }',
        ),
      ),
  ).action(
    run((options: ScopeFlagOptions & { payloadFile: string; json?: boolean }) => {
      assertSharedWriteScope(options);
      return memorySharedWrite(
        runtime,
        { ...parseSharedPayload(options.payloadFile), json: Boolean(options.json) },
        io,
      );
    }),
  );
}

/**
 * Shared records always live in the global root: --global is the explicit form,
 * --project (alone or conflicting with --global) fails closed as CLI_USAGE.
 */
function assertSharedWriteScope(options: ScopeFlagOptions): void {
  if (options.project === undefined) return;
  parseMemoryScope(
    undefined,
    {
      ...(options.global === undefined ? {} : { global: options.global }),
      project: options.project,
    },
    'krx memory shared-write',
  );
  throw new CliUsageError(
    'krx memory shared-write: shared records always target the global root; use krx memory shared-write --global',
  );
}

function parseSharedPayload(path: string): SharedWriteOptions {
  const parsed: unknown = JSON.parse(
    readBoundedRegularFile(path, { maxBytes: 1024 * 1024, subject: 'Shared memory payload' })
      .content,
  );
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Shared memory payload must be a JSON object');
  }
  const record = parsed as Record<string, unknown>;
  const strings = ['kind', 'title', 'conclusion', 'sourceProject'] as const;
  for (const field of strings) {
    if (typeof record[field] !== 'string') {
      throw new Error(`Shared memory payload requires string ${field}`);
    }
  }
  const stringArray = (value: unknown, field: string): string[] => {
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
      throw new Error(`Shared memory payload requires string[] ${field}`);
    }
    return value as string[];
  };
  return {
    kind: record.kind as SharedWriteOptions['kind'],
    title: record.title as string,
    conclusion: record.conclusion as string,
    ...(typeof record.rationale === 'string' ? { rationale: record.rationale } : {}),
    ...(typeof record.application === 'string' ? { application: record.application } : {}),
    evidence: stringArray(record.evidence, 'evidence'),
    sourceRefs: stringArray(record.sourceRefs, 'sourceRefs'),
    sourceProject: record.sourceProject as string,
    ...(typeof record.relevance === 'object' && record.relevance !== null
      ? { relevance: record.relevance as MemoryRelevance }
      : {}),
  };
}
