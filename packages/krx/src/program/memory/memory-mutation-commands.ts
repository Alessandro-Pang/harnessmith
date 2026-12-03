import type { Command } from 'commander';
import {
  activateMemory,
  archiveMemory,
  closeMemory,
  supersedeMemory,
} from '../../commands/memory/memory-lifecycle.js';
import {
  type MemoryPromotionOptions,
  memoryPromotionProposal,
} from '../../commands/memory/memory-promotion.js';
import {
  memoryAssess,
  memoryCorroborate,
  memoryReanchor,
  memoryVerify,
} from '../../commands/memory/memory-verification.js';
import type { Io, Runtime } from '../../types.js';
import type { CommandRunner } from '../types.js';

/** Schema 2 source-verification and lifecycle mutation command registration. */
export function registerMemoryVerificationCommands(
  memory: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  memory
    .command('assess <scope> <memoryId>')
    .description('read-only source verification assessment; never writes a record')
    .option('--json', 'write the assessment as JSON')
    .action(
      run((scope: string, memoryId: string, options: { json?: boolean }) =>
        memoryAssess(runtime, scope, memoryId, io, options),
      ),
    );
  memory
    .command('verify <scope> <memoryId>')
    .description('verify document sources and record the device-local result')
    .option('--dry-run', 'assess only; do not write a verification record')
    .option('--json', 'write the verification result as JSON')
    .action(
      run((scope: string, memoryId: string, options: { dryRun?: boolean; json?: boolean }) =>
        memoryVerify(runtime, scope, memoryId, io, options),
      ),
    );
  memory
    .command('reanchor <scope> <memoryId>')
    .description('manually re-verify and re-anchor a document to current sources')
    .option('--json', 'write the reanchor result as JSON')
    .action(
      run((scope: string, memoryId: string, options: { json?: boolean }) =>
        memoryReanchor(runtime, scope, memoryId, io, options),
      ),
    );
  memory
    .command('corroborate <scope> <memoryId>')
    .description('accumulate an independent corroborating source on an existing record')
    .requiredOption('--source <source>', 'independent source identity')
    .requiredOption('--session <session>', 'session the attestation was observed in')
    .option('--json', 'write the corroboration result as JSON')
    .action(
      run(
        (
          scope: string,
          memoryId: string,
          options: { source: string; session: string; json?: boolean },
        ) =>
          memoryCorroborate(
            runtime,
            scope,
            memoryId,
            { source: options.source, session: options.session },
            io,
            options,
          ),
      ),
    );
}

export function registerMemoryMutationCommands(
  memory: Command,
  runtime: Runtime,
  io: Io,
  run: CommandRunner,
): void {
  memory
    .command('supersede <scope> <memoryId>')
    .description('mark a memory as superseded by another memory (schema 2 status + link)')
    .requiredOption('--by <memoryId>', 'replacement memory id')
    .option('--json', 'write the lifecycle result as JSON')
    .action(
      run((scope: string, memoryId: string, options: { by: string; json?: boolean }) =>
        supersedeMemory(runtime, scope, memoryId, options.by, io, { json: Boolean(options.json) }),
      ),
    );
  memory
    .command('archive <scope> <memoryId>')
    .description('archive a closed memory (schema 2 status transition, not erasure)')
    .option('--force', 'archive an active or blocked memory')
    .option('--json', 'write the lifecycle result as JSON')
    .action(
      run((scope: string, memoryId: string, options: { force?: boolean; json?: boolean }) =>
        archiveMemory(
          runtime,
          scope,
          memoryId,
          { ...(options.force === undefined ? {} : { force: options.force }) },
          io,
          { json: Boolean(options.json) },
        ),
      ),
    );
  memory
    .command('close <scope> <memoryId>')
    .description('complete an active/blocked/proposed memory (schema 2 status transition)')
    .option('--json', 'write the lifecycle result as JSON')
    .action(
      run((scope: string, memoryId: string, options: { json?: boolean }) =>
        closeMemory(runtime, scope, memoryId, io, { json: Boolean(options.json) }),
      ),
    );
  memory
    .command('activate <scope> <memoryId>')
    .description('explicitly activate a proposed memory (user-owned durable activation)')
    .option('--json', 'write the lifecycle result as JSON')
    .action(
      run((scope: string, memoryId: string, options: { json?: boolean }) =>
        activateMemory(runtime, scope, memoryId, io, { json: Boolean(options.json) }),
      ),
    );
  memory
    .command('promote <scope> <memoryId>')
    .description('emit a proposal for promoting memory into an authoritative project document')
    .requiredOption('--target <path>', 'project-relative authoritative document path')
    .requiredOption('--artifact-type <type>', 'adr, docs, tests, schema, lint, or ci')
    .requiredOption('--owner <owner>', 'owner of the authoritative target')
    .requiredOption('--reason <reason>', 'bounded reason for promotion')
    .requiredOption('--verifier <command>', 'exact verifier required after adoption')
    .option(
      '--adoption-evidence <reference...>',
      'evidence that the target already carries the fact',
    )
    .option('--json', 'write the proposal as JSON')
    .action(
      run((scope: string, memoryId: string, options: MemoryPromotionOptions) =>
        memoryPromotionProposal(runtime, scope, memoryId, options, io),
      ),
    );
}
