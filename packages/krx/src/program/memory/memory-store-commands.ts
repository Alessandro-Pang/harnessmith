import type { Command } from 'commander';
import { memoryCapture } from '../../commands/memory/memory-capture.js';
import { memorySharedWrite } from '../../commands/memory/memory-shared.js';
import { memoryStatusCommand } from '../../commands/memory/memory-status.js';
import { memoryRecover, memoryStorageInit } from '../../commands/memory/memory-storage.js';
import { readBoundedRegularFile } from '../../lib/filesystem/bounded-file.js';
import type { CapturePipelineInput } from '../../lib/memory/capture/capture-pipeline.js';
import type {
  CandidateDiscoveryEvent,
  StructuredCandidateFact,
} from '../../lib/memory/input/memory-candidate-discovery.js';
import type { SharedWriteOptions } from '../../lib/memory/shared/global-shared-writer.js';
import type { MemoryRelevance } from '../../lib/memory/storage/memory-digest.js';
import type { Io, Runtime } from '../../types.js';
import type { CommandRunner } from '../types.js';

/** Schema 2 storage, verification and lifecycle mutation command registration. */
export function registerMemoryStorageCommands(
  memory: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  memory
    .command('status [scope]')
    .description('report bounded capture statistics and storage state')
    .option('--json', 'write the status report as JSON')
    .action(
      run((scope: string = '.', options: { json?: boolean }) =>
        memoryStatusCommand(runtime, scope, io, options),
      ),
    );
  memory
    .command('storage-init [scope]')
    .description('clean-install the schema 2 SQLite/Markdown layout for one Memory root')
    .option('--json', 'write the initialization result as JSON')
    .action(
      run((scope: string = '.', options: { json?: boolean }) =>
        memoryStorageInit(runtime, scope, io, options),
      ),
    );
  memory
    .command('recover [scope]')
    .description('explicitly recover one recorded storage operation')
    .requiredOption('--operation <id>', 'exact storage operation id')
    .option('--json', 'write the recovery outcome as JSON')
    .action(
      run((scope: string = '.', options: { operation: string; json?: boolean }) =>
        memoryRecover(runtime, scope, options.operation, io, options),
      ),
    );
  memory
    .command('capture [scope]')
    .description('run the fixed discovery → eligibility → writer/proposal → check → event path')
    .requiredOption('--payload-file <path>', 'read bounded structured turn facts from JSON')
    .option('--json', 'write the capture result as JSON')
    .action(
      run((scope: string = '.', options: { payloadFile: string; json?: boolean }) =>
        memoryCapture(runtime, scope, parseCapturePayload(options.payloadFile), io, options),
      ),
    );
  memory
    .command('shared-write')
    .description('explicitly write one global shared finding or experience')
    .requiredOption('--payload-file <path>', 'read the bounded shared record from JSON')
    .option('--json', 'write the result as JSON')
    .action(
      run((options: { payloadFile: string; json?: boolean }) =>
        memorySharedWrite(
          runtime,
          { ...parseSharedPayload(options.payloadFile), json: Boolean(options.json) },
          io,
        ),
      ),
    );
}

function parseCapturePayload(path: string): CapturePipelineInput {
  const parsed: unknown = JSON.parse(
    readBoundedRegularFile(path, { maxBytes: 1024 * 1024, subject: 'Memory capture payload' })
      .content,
  );
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Memory capture payload must be a JSON object');
  }
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.events) || record.events.length === 0 || record.events.length > 64) {
    throw new Error('Memory capture payload requires 1-64 events');
  }
  const events: CandidateDiscoveryEvent[] = record.events.map((entry) => {
    if (typeof entry !== 'object' || entry === null) {
      throw new Error('Memory capture event must be an object');
    }
    const event = entry as Record<string, unknown>;
    if (
      (event.source !== 'chat' && event.source !== 'tool') ||
      typeof event.text !== 'string' ||
      event.text.length > 16_384
    ) {
      throw new Error('Memory capture event requires source chat|tool and bounded text');
    }
    return {
      source: event.source,
      text: event.text,
      ...(typeof event.taskId === 'string' ? { taskId: event.taskId } : {}),
      ...(typeof event.structured === 'object' && event.structured !== null
        ? { structured: event.structured as StructuredCandidateFact }
        : {}),
    };
  });
  return {
    events,
    ...(typeof record.taskReadOnly === 'boolean' ? { taskReadOnly: record.taskReadOnly } : {}),
    ...(typeof record.origin === 'string' ? { origin: record.origin } : {}),
    ...(typeof record.authorized === 'boolean' ? { authorized: record.authorized } : {}),
    ...(typeof record.source === 'string' ? { source: record.source } : {}),
    ...(typeof record.highValue === 'boolean' ? { highValue: record.highValue } : {}),
  };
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
