import { exampleCaptureEnvelope } from './memory-capture-envelope.js';

/** Structured fact schema for `memory discover-candidates --help`. */
export function structuredEventPayloadHelp(): string {
  return [
    '',
    'Structured event form (alternative to the flat chat event):',
    '  source*     "chat" | "tool"',
    '  text*       string (<= 16384 characters; may be empty for tool facts)',
    '  taskId      string (bounded workstream id)',
    '  structured* object  structured finding/experience fact:',
    '    kind*        "finding" | "experience"',
    '    conclusion*  string (<= 4000 characters)',
    '    rationale    string (<= 4000 characters)',
    '    application  string (<= 4000 characters)',
    '    evidence*    string[] 1-32 bounded single lines (<= 500 characters each)',
    '    sourceRefs*  string[] 1-64 bounded single lines (<= 500 characters each;',
    '                 project-relative paths or typed pointers, never host paths)',
    '',
    'Output: { version: 1, candidates, envelopes } — each envelope is',
    '{ version: 1, candidate } with the continuous candidate sourceDigest;',
    'pass envelopes unchanged to memory evaluate-capture or memory capture.',
    '',
  ].join('\n');
}

/** Envelope schema and example for `memory evaluate-capture --help`. */
export function captureEnvelopePayloadHelp(): string {
  const example = {
    envelope: exampleCaptureEnvelope(),
    context: { rootInitialized: true },
  };
  return [
    '',
    'Envelope form (alternative to the flat self-assessment; keys * = required):',
    '  envelope* object  one versioned discover-candidates envelope { version: 1, candidate }',
    '  context   object  optional advisory hints, all recomputed by memory capture:',
    '    taskReadOnly    boolean (default false)',
    '    authorized      boolean (default true)',
    '    rootInitialized boolean (default true)',
    '    existingMatch   "none" | "same" | "source-update" (default "none")',
    '  Eligibility is derived mechanically from the candidate; the result adds',
    '  candidateDigest so identity stays continuous across the capture chain.',
    '',
    'Envelope example:',
    `  ${JSON.stringify(example)}`,
    '',
  ].join('\n');
}
