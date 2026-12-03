import type { Command } from 'commander';
import {
  type CommandPayloadSchema,
  executeCommandPayload,
  resolveCommandPayload,
} from '../../lib/filesystem/command/command-payload.js';
import { commandPayloadHelp } from '../../lib/filesystem/command/command-payload-help.js';
import {
  type CaptureEligibilityInput,
  captureEligibilityValues,
  evaluateCaptureEligibility,
} from '../../lib/memory/input/memory-capture-eligibility.js';
import { evaluateCaptureEnvelope } from '../../lib/memory/input/memory-capture-envelope.js';
import { resolveCaptureEnvelopePayload } from '../../lib/memory/input/memory-capture-payload.js';
import { captureEnvelopePayloadHelp } from '../../lib/memory/input/memory-capture-payload-help.js';
import type { Io } from '../../types.js';
import type { CommandRunner } from '../types.js';

const captureEligibilityPayloadSchema = {
  fields: {
    evaluation: 'string',
    candidateKind: 'string',
    retention: 'string',
    taskReadOnly: 'boolean',
    highValue: 'boolean',
    rootInitialized: 'boolean',
    typedWriter: 'string',
    authorized: 'boolean',
    source: 'string',
    containsSecret: 'boolean',
    sensitiveData: 'string',
    cheaplyRecoverable: 'boolean',
    oneShotAuthorization: 'boolean',
    authoritativeDuplicate: 'boolean',
    existingMatch: 'string',
  },
  values: captureEligibilityValues,
  required: [
    'evaluation',
    'candidateKind',
    'retention',
    'taskReadOnly',
    'highValue',
    'rootInitialized',
    'typedWriter',
    'authorized',
    'source',
    'containsSecret',
    'sensitiveData',
    'cheaplyRecoverable',
    'oneShotAuthorization',
    'authoritativeDuplicate',
    'existingMatch',
  ],
} as const satisfies CommandPayloadSchema;

export function registerMemoryCaptureEligibilityCommand(
  memory: Command,
  io: Io,
  run: CommandRunner,
): void {
  memory
    .command('evaluate-capture')
    .description('evaluate one Memory capture candidate without writing it')
    .requiredOption('--payload-file <path>', 'read the complete candidate from bounded JSON')
    .option('--consume-payload-file', 'delete the unchanged payload after schema validation')
    .option('--json', 'write a machine-readable eligibility result')
    .addHelpText(
      'after',
      commandPayloadHelp(
        captureEligibilityPayloadSchema,
        'one flat self-assessment, or the versioned envelope below',
      ) + captureEnvelopePayloadHelp(),
    )
    .action(
      run((options) => {
        // The envelope form derives the flat self-assessment mechanically; the
        // legacy flat payload keeps its exact schema and error contract.
        const envelopePayload = resolveCaptureEnvelopePayload('memory evaluate-capture', options);
        if (envelopePayload) {
          const result = evaluateCaptureEnvelope(envelopePayload.envelope, envelopePayload.context);
          io.log(
            envelopePayload.json
              ? JSON.stringify(result)
              : `${result.status}: ${result.reasonCode}`,
          );
          envelopePayload.consume?.();
          return result;
        }
        const payload = resolveCommandPayload<CaptureEligibilityInput>(
          'memory evaluate-capture',
          options,
          captureEligibilityPayloadSchema,
        );
        return executeCommandPayload(payload, (resolved) => {
          const result = evaluateCaptureEligibility(resolved);
          io.log(options.json ? JSON.stringify(result) : `${result.status}: ${result.reasonCode}`);
          return result;
        });
      }),
    );
}
