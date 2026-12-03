import type { Command } from 'commander';
import {
  type CommandPayloadSchema,
  executeCommandPayload,
  resolveCommandPayload,
} from '../../lib/filesystem/command/command-payload.js';
import { commandPayloadHelp } from '../../lib/filesystem/command/command-payload-help.js';
import {
  type CandidateDiscoveryEvent,
  candidateDiscoverySources,
  discoverMemoryCandidates,
} from '../../lib/memory/input/memory-candidate-discovery.js';
import { captureEnvelopeFor } from '../../lib/memory/input/memory-capture-envelope.js';
import { resolveStructuredEventPayload } from '../../lib/memory/input/memory-capture-payload.js';
import { structuredEventPayloadHelp } from '../../lib/memory/input/memory-capture-payload-help.js';
import type { Io } from '../../types.js';
import type { CommandRunner } from '../types.js';

const candidateDiscoveryPayloadSchema = {
  fields: {
    source: 'string',
    text: 'string',
    taskId: 'string',
  },
  values: { source: candidateDiscoverySources },
  required: ['source', 'text'],
} as const satisfies CommandPayloadSchema;

export function registerMemoryCandidateDiscoveryCommand(
  memory: Command,
  io: Io,
  run: CommandRunner,
): void {
  memory
    .command('discover-candidates')
    .description('discover typed Memory candidates without writing them')
    .requiredOption('--payload-file <path>', 'read one bounded conversation or tool event')
    .option('--consume-payload-file', 'delete the unchanged payload after processing')
    .option('--json', 'write machine-readable candidates')
    .addHelpText(
      'after',
      commandPayloadHelp(
        candidateDiscoveryPayloadSchema,
        'candidates are hints; their versioned envelopes feed evaluate-capture/capture unchanged',
      ) + structuredEventPayloadHelp(),
    )
    .action(
      run((options) => {
        const emit = (candidates: ReturnType<typeof discoverMemoryCandidates>, json: boolean) => {
          const result = {
            version: 1,
            candidates,
            envelopes: candidates.map(captureEnvelopeFor),
          };
          io.log(json ? JSON.stringify(result) : `candidates: ${candidates.length}`);
          return result;
        };
        // Structured facts need nested payload validation; flat chat events keep
        // the existing schema path (and its exact error contract) unchanged.
        const structured = resolveStructuredEventPayload('memory discover-candidates', options);
        if (structured) {
          const result = emit(discoverMemoryCandidates(structured.event), structured.json);
          structured.consume?.();
          return result;
        }
        const payload = resolveCommandPayload<CandidateDiscoveryEvent>(
          'memory discover-candidates',
          options,
          candidateDiscoveryPayloadSchema,
        );
        return executeCommandPayload(payload, (resolved) =>
          emit(discoverMemoryCandidates(resolved), Boolean(options.json)),
        );
      }),
    );
}
