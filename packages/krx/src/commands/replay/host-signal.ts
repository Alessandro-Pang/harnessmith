import { join } from 'node:path';
import { readBoundedRegularFile } from '../../lib/filesystem/bounded-file.js';
import { processHostSignal } from '../../lib/host/host-signal.js';
import {
  codexHookSignalInput,
  type HostSignalInput,
  type HostSignalResult,
} from '../../lib/host/host-signal-contract.js';
import {
  captureHandoffStorage,
  type HandoffStorageOptions,
} from '../../lib/memory/handoff/handoff-store.js';
import { resolveProjectMemoryContext } from '../../lib/memory/project/project-memory-context.js';
import { canonicalJsonString } from '../../lib/memory/storage/canonical-json.js';
import { resolveStorageScope } from '../../lib/memory/storage/storage-transaction.js';
import { evaluateSignalReplay, type SignalReplayReport } from '../../lib/replay/signal-replay.js';
import {
  assertNoHighConfidenceSecret,
  assertNoHighConfidenceSecretInValue,
} from '../../lib/security/secret-hygiene.js';
import { boundCentralTaskRoot } from '../../lib/task/task-root.js';
import { readTask } from '../../lib/task/task-store.js';
import type { Io, Runtime } from '../../types.js';

const maximumSignalPayloadBytes = 256 * 1024;

export interface HostSignalCommandOptions {
  payloadFile?: string;
  /** Exact stdin bytes delivered by a managed Codex hook. */
  stdin?: string;
  commandExact?: string;
  supplementFile?: string;
  json?: boolean;
}

interface SignalEnvelope {
  signalId?: string;
  event: string;
  payload: unknown;
  commandExact?: string;
  pointers?: HostSignalInput['pointers'];
  host?: HostSignalInput['host'];
  cwd?: string;
}

function parseJsonFile(path: string, subject: string): unknown {
  const file = readBoundedRegularFile(path, { maxBytes: maximumSignalPayloadBytes, subject });
  let value: unknown;
  try {
    value = JSON.parse(file.content);
  } catch (error) {
    throw new Error(`${subject} contains invalid JSON: ${path}`, { cause: error });
  }
  assertNoHighConfidenceSecretInValue(value, subject);
  return value;
}

function defaultCommandExact(): string {
  return process.argv.join(' ');
}

function resolveSignalInput(options: HostSignalCommandOptions): HostSignalInput {
  const commandExact = options.commandExact ?? defaultCommandExact();
  // The receipt contract never carries secrets: the CLI option and the default argv
  // are scanned before any payload or receipt write.
  assertNoHighConfidenceSecret([commandExact], 'Host signal command');
  if (options.stdin !== undefined) {
    if (options.payloadFile) {
      throw new Error('Host signal accepts either --stdin or --payload-file, not both');
    }
    let payload: unknown;
    try {
      payload = JSON.parse(options.stdin);
    } catch (error) {
      throw new Error('Host signal stdin is not valid JSON', { cause: error });
    }
    assertNoHighConfidenceSecretInValue(payload, 'Host signal stdin');
    return codexHookSignalInput(payload, options.stdin, commandExact);
  }
  if (!options.payloadFile?.trim()) {
    throw new Error('Host signal requires --payload-file <path> or --stdin');
  }
  const envelope = parseJsonFile(options.payloadFile, 'Host signal envelope') as SignalEnvelope;
  if (!envelope || typeof envelope !== 'object' || typeof envelope.event !== 'string') {
    throw new Error('Host signal envelope requires an event');
  }
  if (envelope.payload === undefined) {
    throw new Error('Host signal envelope requires a payload');
  }
  return {
    ...(envelope.signalId === undefined ? {} : { signalId: envelope.signalId }),
    event: envelope.event,
    payloadText: canonicalJsonString(envelope.payload),
    payloadPath: options.payloadFile,
    commandExact: envelope.commandExact ?? commandExact,
    ...(envelope.pointers === undefined ? {} : { pointers: envelope.pointers }),
    ...(envelope.host === undefined ? {} : { host: envelope.host }),
    ...(envelope.cwd === undefined ? {} : { cwd: envelope.cwd }),
  };
}

/** Deterministic host signal intake; the supplement writer stays typed. */
export function hostSignalCommand(
  runtime: Runtime,
  scope: string,
  options: HostSignalCommandOptions,
  io: Io = console,
): HostSignalResult {
  const input = resolveSignalInput(options);
  if (options.supplementFile) {
    const supplement = parseJsonFile(options.supplementFile, 'Host signal supplement');
    input.supplement = supplement as HandoffStorageOptions;
  }
  const result = processHostSignal(runtime, scope, input, io, {
    json: Boolean(options.json),
    commitSupplement: (supplement) => {
      const readTaskBinding = (taskId: string) => {
        const storageScope = resolveStorageScope(runtime, scope);
        // Task bindings require the bound central Task store; global personal
        // Memory and unbound/conflict contexts never read a fallback root.
        const taskRoot = boundCentralTaskRoot(runtime, storageScope.context);
        const task = readTask(storageScope.context.projectRoot ?? scope, taskId, taskRoot).value;
        return { status: task.status, nextAction: task.nextAction };
      };
      const written = captureHandoffStorage(runtime, scope, supplement, io, { readTaskBinding });
      const memoryRoot = resolveProjectMemoryContext(runtime, scope).memoryRoot;
      return { action: written.action, path: join(memoryRoot, written.bodyPath) };
    },
  });
  return result;
}

/** Exit code contract: honest failure is visible, never a fake success. */
export function hostSignalExitCode(result: HostSignalResult): number {
  if (result.status === 'new-payload-required') return 2;
  if (result.status === 'checkpoint-not-persisted') return 1;
  return 0;
}

/** Read-only signal replay classification (`replay signal`). */
export function verifySignalReplay(
  payloadFile: string,
  { json = false }: { json?: boolean } = {},
  io: Io = console,
): SignalReplayReport {
  if (!payloadFile?.trim())
    throw new Error('Signal replay verification requires --payload-file <path>');
  const input = parseJsonFile(payloadFile, 'Signal replay payload');
  const report = evaluateSignalReplay(input as Parameters<typeof evaluateSignalReplay>[0]);
  if (json) io.log(JSON.stringify(report, null, 2));
  else io.log(`${report.result}: ${report.decision} (${report.reasonCode})`);
  return report;
}
