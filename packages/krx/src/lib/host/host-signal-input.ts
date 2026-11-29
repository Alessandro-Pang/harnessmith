import { resolve } from 'node:path';
import type { ProjectMemoryContext } from '../memory/project/project-memory-context.js';
import { evaluateSignalReplay, type SignalReplayReport } from '../replay/signal-replay.js';
import {
  assertSignalId,
  type HostSignalInput,
  type HostSignalReceipt,
} from './host-signal-contract.js';

/** Input validation, receipt construction and replay classification wiring. */

const maximumSignalPayloadBytes = 256 * 1024;

export function assertHostSignalInput(input: HostSignalInput): void {
  if (typeof input.event !== 'string' || !input.event.trim() || input.event.length > 64) {
    throw new Error('Host signal event must be one bounded non-empty line');
  }
  if (typeof input.payloadText !== 'string' || input.payloadText.length === 0) {
    throw new Error('Host signal payload must be non-empty');
  }
  if (Buffer.byteLength(input.payloadText, 'utf8') > maximumSignalPayloadBytes) {
    throw new Error('Host signal payload exceeds the 256 KiB budget');
  }
  if (
    typeof input.commandExact !== 'string' ||
    !input.commandExact.trim() ||
    /\r|\n/u.test(input.commandExact)
  ) {
    throw new Error('Host signal commandExact must be one non-empty line');
  }
  if (input.signalId !== undefined) assertSignalId(input.signalId);
  if (input.pointers?.task && typeof input.pointers.task.id !== 'string') {
    throw new Error('Host signal task pointer requires an id');
  }
  if (
    input.pointers?.handoff &&
    (typeof input.pointers.handoff.sessionBase !== 'string' ||
      !Number.isSafeInteger(input.pointers.handoff.handoffGeneration) ||
      input.pointers.handoff.handoffGeneration < 1)
  ) {
    throw new Error('Host signal handoff pointer requires sessionBase and generation');
  }
}

export function buildHostSignalReceipt(
  input: HostSignalInput,
  context: ProjectMemoryContext,
  scopeInput: string,
  signalId: string,
  payloadPath: string,
  digest: string,
  now: string,
): HostSignalReceipt {
  return {
    schemaVersion: 1,
    signalId,
    event: input.event,
    receivedAt: now,
    payload: { path: payloadPath, digest },
    commandExact: input.commandExact,
    pointers: { task: input.pointers?.task ?? null, handoff: input.pointers?.handoff ?? null },
    workspace: {
      cwd: input.cwd ?? context.projectRoot ?? resolve(scopeInput),
      projectId: context.projectId,
      workspaceId: context.workspaceId,
    },
    host: {
      session: input.host?.session ?? null,
      transcriptPath: input.host?.transcriptPath ?? null,
    },
  };
}

export type ReplayClassifier = (previous: HostSignalReceipt | null) => SignalReplayReport;

export function makeReplayClassifier(
  signalId: string,
  payloadPath: string,
  digest: string,
  commandExact: string,
): ReplayClassifier {
  return (previous) =>
    evaluateSignalReplay({
      signalId,
      previousSignalId: previous?.signalId,
      previous: previous
        ? {
            path: previous.payload.path,
            digest: previous.payload.digest,
            commandExact: previous.commandExact,
          }
        : null,
      next: { path: payloadPath, digest, commandExact },
    });
}
