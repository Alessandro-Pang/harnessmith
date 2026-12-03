import { existsSync, lstatSync, rmSync } from 'node:fs';
import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import { containsHighConfidenceSecretInValue } from '../../security/secret-hygiene.js';
import type { CandidateDiscoveryEvent } from './memory-candidate-discovery.js';
import type { CaptureEnvelope, CaptureEnvelopeContext } from './memory-capture-envelope.js';
import { parseCaptureEnvelope } from './memory-capture-envelope-parse.js';
import { type StructuredCandidateFact, validateStructuredFact } from './memory-structured-fact.js';

/**
 * Nested payload resolution for the capture chain. The shared flat
 * CommandPayloadSchema cannot express nested objects, so `discover-candidates`
 * (structured facts) and `evaluate-capture` (versioned envelopes) peek the
 * bounded payload file here and fall back to the existing flat schema when the
 * nested key is absent. Consumption mirrors the flat payload identity guard:
 * only the exact unchanged regular file is deleted.
 */
const maximumNestedPayloadBytes = 256 * 1024;

export interface NestedPayloadCli {
  payloadFile?: unknown;
  consumePayloadFile?: unknown;
  json?: unknown;
}

interface NestedPayloadBase {
  record: Record<string, unknown>;
  json: boolean;
  consume?: () => void;
}

function plainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function readNestedPayload(command: string, cli: NestedPayloadCli): NestedPayloadBase | undefined {
  if (cli.payloadFile === undefined) return undefined;
  if (typeof cli.payloadFile !== 'string' || !cli.payloadFile.trim()) {
    throw new Error(`${command} --payload-file requires a non-empty path`);
  }
  if (cli.consumePayloadFile !== undefined && typeof cli.consumePayloadFile !== 'boolean') {
    throw new Error(`${command} --consume-payload-file must be boolean`);
  }
  if (cli.json !== undefined && typeof cli.json !== 'boolean') {
    throw new Error(`${command} --json must be boolean`);
  }
  const { path, content, identity } = readBoundedRegularFile(cli.payloadFile, {
    maxBytes: maximumNestedPayloadBytes,
    subject: 'Command payload file',
  });
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new Error(`Command payload file contains invalid JSON: ${path}`, { cause: error });
  }
  if (!plainObject(parsed)) {
    throw new Error(`${command} payload must be a top-level plain object`);
  }
  const record = parsed;
  const consume = cli.consumePayloadFile
    ? () => {
        const current = lstatSync(path);
        if (
          current.isSymbolicLink() ||
          !current.isFile() ||
          current.dev !== identity.dev ||
          current.ino !== identity.ino ||
          current.size !== identity.size ||
          current.mtimeMs !== identity.mtimeMs ||
          current.ctimeMs !== identity.ctimeMs
        ) {
          throw new Error(`Command payload file changed before consumption: ${path}`);
        }
        rmSync(path);
        if (existsSync(path)) throw new Error(`Command payload file was not consumed: ${path}`);
      }
    : undefined;
  return { record, json: cli.json === true, ...(consume === undefined ? {} : { consume }) };
}

function assertAllowedKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  command: string,
): void {
  const unknown = Object.keys(record).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new Error(
      `${command} payload has unknown key: ${unknown[0]}; allowed keys: ${allowed.join(', ')}`,
    );
  }
}

export interface ResolvedEnvelopePayload {
  envelope: CaptureEnvelope;
  context?: CaptureEnvelopeContext;
  json: boolean;
  consume?: () => void;
}

/** Envelope form for evaluate-capture; undefined leaves the flat schema in charge. */
export function resolveCaptureEnvelopePayload(
  command: string,
  cli: NestedPayloadCli,
): ResolvedEnvelopePayload | undefined {
  const base = readNestedPayload(command, cli);
  if (!base || !('envelope' in base.record)) return undefined;
  assertAllowedKeys(base.record, ['envelope', 'context'], command);
  const envelope = parseCaptureEnvelope(base.record.envelope);
  let context: CaptureEnvelopeContext | undefined;
  if (base.record.context !== undefined) {
    if (!plainObject(base.record.context)) {
      throw new Error(`${command} payload context must be a JSON object`);
    }
    assertAllowedKeys(
      base.record.context,
      ['taskReadOnly', 'authorized', 'rootInitialized', 'existingMatch'],
      `${command} context`,
    );
    const raw = base.record.context;
    for (const field of ['taskReadOnly', 'authorized', 'rootInitialized'] as const) {
      if (raw[field] !== undefined && typeof raw[field] !== 'boolean') {
        throw new Error(`${command} context ${field} must be boolean`);
      }
    }
    if (
      raw.existingMatch !== undefined &&
      !['none', 'same', 'source-update'].includes(String(raw.existingMatch))
    ) {
      throw new Error(`${command} context existingMatch must be one of none, same, source-update`);
    }
    context = {
      ...(typeof raw.taskReadOnly === 'boolean' ? { taskReadOnly: raw.taskReadOnly } : {}),
      ...(typeof raw.authorized === 'boolean' ? { authorized: raw.authorized } : {}),
      ...(typeof raw.rootInitialized === 'boolean' ? { rootInitialized: raw.rootInitialized } : {}),
      ...(raw.existingMatch === undefined
        ? {}
        : { existingMatch: raw.existingMatch as 'none' | 'same' | 'source-update' }),
    };
  }
  return {
    envelope,
    ...(context === undefined ? {} : { context }),
    json: base.json,
    ...(base.consume === undefined ? {} : { consume: base.consume }),
  };
}

export interface ResolvedStructuredEventPayload {
  event: CandidateDiscoveryEvent;
  json: boolean;
  consume?: () => void;
}

function parseStructuredFact(value: unknown): StructuredCandidateFact {
  if (!plainObject(value)) {
    throw new Error('Memory capture event structured must be a JSON object');
  }
  assertAllowedKeys(
    value,
    ['kind', 'conclusion', 'rationale', 'application', 'evidence', 'sourceRefs'],
    'Memory capture event structured',
  );
  if (value.kind !== 'finding' && value.kind !== 'experience') {
    throw new Error('Memory capture event structured kind must be finding or experience');
  }
  if (typeof value.conclusion !== 'string') {
    throw new Error('Memory capture event structured conclusion must be a string');
  }
  if (!Array.isArray(value.evidence) || !Array.isArray(value.sourceRefs)) {
    throw new Error(
      'Memory capture event structured evidence and sourceRefs must be string arrays',
    );
  }
  const fact: StructuredCandidateFact = {
    kind: value.kind,
    conclusion: value.conclusion,
    ...(typeof value.rationale === 'string' ? { rationale: value.rationale } : {}),
    ...(typeof value.application === 'string' ? { application: value.application } : {}),
    evidence: value.evidence as string[],
    sourceRefs: value.sourceRefs as string[],
  };
  validateStructuredFact(fact);
  return fact;
}

/**
 * Validate one turn event record (shared by discover-candidates and the
 * capture payload). `structured` is optional here; when present it must pass
 * the same bounded fact validation as discovery.
 */
export function parseCandidateEventRecord(
  record: Record<string, unknown>,
): CandidateDiscoveryEvent {
  // Deep-scan the RAW record BEFORE the projection below drops extra keys
  // (e.g. `metadata.token`). A secret anywhere in the original event must fail
  // closed even when the projected source/text/taskId/structured fields are
  // clean and would otherwise discover a writable candidate. Only the boolean
  // verdict is carried forward; the secret material itself is never retained.
  const rawSecretDetected = containsHighConfidenceSecretInValue(record);
  if (
    (record.source !== 'chat' && record.source !== 'tool') ||
    typeof record.text !== 'string' ||
    record.text.length > 16_384
  ) {
    throw new Error('Memory capture event requires source chat|tool and bounded text');
  }
  if (
    record.taskId !== undefined &&
    (typeof record.taskId !== 'string' || !record.taskId.trim() || record.taskId.length > 200)
  ) {
    throw new Error('Memory capture event taskId must be a bounded non-empty string');
  }
  return {
    source: record.source,
    text: record.text,
    ...(typeof record.taskId === 'string' ? { taskId: record.taskId } : {}),
    ...(record.structured === undefined
      ? {}
      : { structured: parseStructuredFact(record.structured) }),
    ...(rawSecretDetected ? { rawSecretDetected: true } : {}),
  };
}

/** Structured event form for discover-candidates; undefined keeps the flat schema. */
export function resolveStructuredEventPayload(
  command: string,
  cli: NestedPayloadCli,
): ResolvedStructuredEventPayload | undefined {
  const base = readNestedPayload(command, cli);
  if (!base || !('structured' in base.record)) return undefined;
  assertAllowedKeys(base.record, ['source', 'text', 'taskId', 'structured'], command);
  const event = parseCandidateEventRecord(base.record);
  return {
    event,
    json: base.json,
    ...(base.consume === undefined ? {} : { consume: base.consume }),
  };
}
