import { readBoundedRegularFile } from '../../filesystem/bounded-file.js';
import type { CandidateDiscoveryEvent } from '../input/memory-candidate-discovery.js';
import { type CaptureEnvelope, exampleCaptureEnvelope } from '../input/memory-capture-envelope.js';
import { parseCaptureEnvelope } from '../input/memory-capture-envelope-parse.js';
import { parseCandidateEventRecord } from '../input/memory-capture-payload.js';
import type { CapturePipelineInput } from './capture-pipeline.js';

/**
 * Bounded capture payload contract: the legacy `events` form keeps working
 * unchanged, and the versioned `envelopes` form accepts discover-candidates
 * output directly so candidateDigest/identity stay continuous. Exactly one
 * form is allowed; self-reported audit fields never grant permission.
 */
const maximumCapturePayloadBytes = 1024 * 1024;
const maximumCaptureItems = 64;

function plainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Optional payload fields are type-checked, never coerced. A malformed value is a
 * caller bug that must fail closed: silently dropping it would turn an intended
 * `taskReadOnly: "true"` into `false` and enable writes on a read-only task.
 */
function optionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new Error(`Memory capture payload ${key} must be a boolean`);
  }
  return value;
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') {
    throw new Error(`Memory capture payload ${key} must be a string`);
  }
  return value;
}

export function parseCapturePayload(path: string): CapturePipelineInput {
  const parsed: unknown = JSON.parse(
    readBoundedRegularFile(path, {
      maxBytes: maximumCapturePayloadBytes,
      subject: 'Memory capture payload',
    }).content,
  );
  if (!plainObject(parsed)) {
    throw new Error('Memory capture payload must be a JSON object');
  }
  const record = parsed;
  const allowed = [
    'events',
    'envelopes',
    'taskReadOnly',
    'origin',
    'authorized',
    'source',
    'highValue',
  ];
  const unknown = Object.keys(record).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new Error(
      `Memory capture payload has unknown key: ${unknown[0]}; allowed keys: ${allowed.join(', ')}`,
    );
  }
  const hasEvents = record.events !== undefined;
  const hasEnvelopes = record.envelopes !== undefined;
  if (hasEvents === hasEnvelopes) {
    throw new Error('Memory capture payload requires exactly one of events or envelopes');
  }
  let events: CandidateDiscoveryEvent[] = [];
  let envelopes: CaptureEnvelope[] | undefined;
  if (hasEvents) {
    if (
      !Array.isArray(record.events) ||
      record.events.length < 1 ||
      record.events.length > maximumCaptureItems
    ) {
      throw new Error('Memory capture payload requires 1-64 events');
    }
    events = record.events.map((entry) => {
      if (!plainObject(entry)) {
        throw new Error('Memory capture event must be an object');
      }
      return parseCandidateEventRecord(entry);
    });
  } else {
    if (
      !Array.isArray(record.envelopes) ||
      record.envelopes.length < 1 ||
      record.envelopes.length > maximumCaptureItems
    ) {
      throw new Error('Memory capture payload requires 1-64 envelopes');
    }
    envelopes = record.envelopes.map((entry) => parseCaptureEnvelope(entry));
  }
  const taskReadOnly = optionalBoolean(record, 'taskReadOnly');
  const origin = optionalString(record, 'origin');
  const authorized = optionalBoolean(record, 'authorized');
  const source = optionalString(record, 'source');
  const highValue = optionalBoolean(record, 'highValue');
  return {
    events,
    ...(envelopes === undefined ? {} : { envelopes }),
    ...(taskReadOnly === undefined ? {} : { taskReadOnly }),
    ...(origin === undefined ? {} : { origin }),
    ...(authorized === undefined ? {} : { authorized }),
    ...(source === undefined ? {} : { source }),
    ...(highValue === undefined ? {} : { highValue }),
  };
}

/** Full payload schema and paste-ready examples for `memory capture --help`. */
export function capturePayloadHelp(): string {
  const eventsExample = {
    events: [
      {
        source: 'tool',
        text: '',
        structured: {
          kind: 'finding',
          conclusion: 'The lock ordering causes the deadlock.',
          rationale: 'Two writers acquire the same locks in opposite order.',
          application: 'Acquire locks in a single canonical order.',
          evidence: ['Reproduced with two concurrent writers.'],
          sourceRefs: ['file:src/locking/memory-lock.ts'],
        },
      },
    ],
  };
  const envelopeExample = { envelopes: [exampleCaptureEnvelope()] };
  return [
    '',
    'Payload keys (JSON object via --payload-file; exactly one of events or envelopes):',
    '  events       array    1-64 turn events; discovery runs inside the pipeline',
    '  envelopes    array    1-64 versioned CaptureEnvelopes emitted by discover-candidates',
    '  taskReadOnly boolean  skip non-profile candidates when the task is read-only',
    '  origin       string   audit-only self report; never grants permission',
    '  authorized   boolean  audit-only self report; authorization is recomputed',
    '  source       string   audit-only self report; sources are recomputed',
    '  highValue    boolean  audit-only self report; value is recomputed',
    '',
    'Event keys (* = required):',
    '  source*     "chat" | "tool"',
    '  text*       string (<= 16384 characters)',
    '  taskId      string (bounded workstream id)',
    '  structured  object  structured finding/experience fact:',
    '    kind*        "finding" | "experience"',
    '    conclusion*  string (<= 4000 characters)',
    '    rationale    string (<= 4000 characters)',
    '    application  string (<= 4000 characters)',
    '    evidence*    string[] 1-32 bounded single lines (<= 500 characters each)',
    '    sourceRefs*  string[] 1-64 bounded single lines (<= 500 characters each;',
    '                 project-relative paths or typed pointers, never host paths)',
    '',
    'Envelope keys (* = required):',
    '  version*   1',
    '  candidate* object  one discover-candidates candidate: version, kind, purpose,',
    '             retention, evidence, confidence, text, source, reasonCode, optional',
    '             key/workstream/namespace/details, and the continuous sourceDigest',
    '',
    'Example (events):',
    `  ${JSON.stringify(eventsExample)}`,
    '',
    'Example (envelopes):',
    `  ${JSON.stringify(envelopeExample)}`,
    '',
  ].join('\n');
}
