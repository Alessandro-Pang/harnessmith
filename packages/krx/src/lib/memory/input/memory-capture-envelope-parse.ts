import { sha256Text } from '../storage/canonical-json.js';
import type { MemoryCandidate } from './memory-candidate-discovery.js';
import { type CaptureEnvelope, captureEnvelopeVersion } from './memory-capture-envelope.js';
import { assertSourceReferenceBoundary } from './memory-input.js';
import {
  type CandidateDetails,
  structuredFactLimits,
  validateBoundedLines,
} from './memory-structured-fact.js';

/**
 * Strict fail-closed envelope parsing. The candidate shape is closed, every
 * enum is checked, structured details stay bounded, source refs keep the
 * traceability boundary, and the digest identity is recomputed, never trusted.
 */
const envelopeCandidateKinds = ['input', 'profile', 'finding', 'experience'] as const;
const envelopePurposes = ['acceptance', 'constraint', 'explicit-retain'] as const;
const envelopeRetentions = ['workstream', 'durable'] as const;
const envelopeEvidence = ['explicit', 'observed'] as const;
const envelopeConfidence = ['high', 'medium'] as const;
const envelopeSources = ['chat', 'tool'] as const;
const envelopeNamespaces = ['global', 'project'] as const;
const envelopeReasonCodes = [
  'explicit-cross-task-standard',
  'task-acceptance-requirement',
  'explicit-cross-task-language',
  'explicit-cross-task-library',
  'explicit-cross-task-conclusion-first',
  'repeated-observation',
  'project-long-term-constraint',
  'structured-finding',
  'structured-experience',
] as const;

const candidateKeys = [
  'version',
  'kind',
  'purpose',
  'retention',
  'evidence',
  'confidence',
  'text',
  'source',
  'key',
  'workstream',
  'namespace',
  'details',
  'structuredEvidence',
  'structuredSourceRefs',
  'sourceDigest',
  'reasonCode',
] as const;

function plainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertClosedKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  subject: string,
): void {
  const unknown = Object.keys(record).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new Error(
      `${subject} has unknown key: ${unknown[0]}; allowed keys: ${allowed.join(', ')}`,
    );
  }
}

function assertEnum(value: unknown, allowed: readonly string[], field: string): void {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new Error(`Capture envelope candidate ${field} must be one of ${allowed.join(', ')}`);
  }
}

function parseCandidateDetails(value: unknown): CandidateDetails {
  if (!plainObject(value)) {
    throw new Error('Capture envelope candidate details must be a JSON object');
  }
  assertClosedKeys(
    value,
    ['rationale', 'application', 'evidence', 'sourceRefs'],
    'Capture envelope candidate details',
  );
  for (const field of ['rationale', 'application'] as const) {
    const item = value[field];
    if (
      item !== undefined &&
      (typeof item !== 'string' || item.length > structuredFactLimits.maxRationaleChars)
    ) {
      throw new Error(
        `Capture envelope candidate details ${field} must be a string of at most ${structuredFactLimits.maxRationaleChars} characters`,
      );
    }
  }
  if (!Array.isArray(value.evidence) || !Array.isArray(value.sourceRefs)) {
    throw new Error(
      'Capture envelope candidate details evidence and sourceRefs must be string arrays',
    );
  }
  validateBoundedLines(
    value.evidence,
    'evidence',
    structuredFactLimits.maxEvidenceItems,
    structuredFactLimits.maxEvidenceItemChars,
  );
  validateBoundedLines(
    value.sourceRefs,
    'sourceRefs',
    structuredFactLimits.maxSourceRefs,
    structuredFactLimits.maxSourceRefChars,
  );
  const rationale = typeof value.rationale === 'string' ? value.rationale.trim() : '';
  const application = typeof value.application === 'string' ? value.application.trim() : '';
  return {
    ...(rationale ? { rationale } : {}),
    ...(application ? { application } : {}),
    evidence: (value.evidence as string[]).map((item) => item.trim()),
    sourceRefs: (value.sourceRefs as string[]).map((ref) => ref.trim()),
  };
}

function parseOptionalBoundedLines(
  value: unknown,
  field: 'structuredEvidence' | 'structuredSourceRefs',
  maximumItems: number,
  maximumItemChars: number,
): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new Error(`Capture envelope candidate ${field} must be a string array`);
  }
  validateBoundedLines(value, field, maximumItems, maximumItemChars);
  return (value as string[]).map((item) => item.trim());
}

function parseEnvelopeCandidate(value: unknown): MemoryCandidate {
  if (!plainObject(value)) {
    throw new Error('Capture envelope candidate must be a JSON object');
  }
  assertClosedKeys(value, candidateKeys, 'Capture envelope candidate');
  if (value.version !== 1) {
    throw new Error('Capture envelope candidate version must be 1');
  }
  assertEnum(value.kind, envelopeCandidateKinds, 'kind');
  assertEnum(value.purpose, envelopePurposes, 'purpose');
  assertEnum(value.retention, envelopeRetentions, 'retention');
  assertEnum(value.evidence, envelopeEvidence, 'evidence');
  assertEnum(value.confidence, envelopeConfidence, 'confidence');
  assertEnum(value.source, envelopeSources, 'source');
  assertEnum(value.reasonCode, envelopeReasonCodes, 'reasonCode');
  if (typeof value.text !== 'string' || !value.text.trim() || value.text.length > 16_384) {
    throw new Error(
      'Capture envelope candidate text must be a non-empty string of at most 16384 characters',
    );
  }
  for (const field of ['key', 'workstream'] as const) {
    const item = value[field];
    if (
      item !== undefined &&
      (typeof item !== 'string' || !item.trim() || /[\r\n]/u.test(item) || item.length > 200)
    ) {
      throw new Error(`Capture envelope candidate ${field} must be a bounded single line string`);
    }
  }
  if (value.namespace !== undefined) {
    assertEnum(value.namespace, envelopeNamespaces, 'namespace');
  }
  const structuredKind = value.kind === 'finding' || value.kind === 'experience';
  if (structuredKind && value.details === undefined) {
    throw new Error('Capture envelope finding/experience candidate requires bounded details');
  }
  const details = value.details === undefined ? undefined : parseCandidateDetails(value.details);
  if (details) {
    assertSourceReferenceBoundary(
      details.sourceRefs,
      value.kind === 'experience' ? 'Experience' : 'Finding',
    );
  }
  const structuredEvidence = parseOptionalBoundedLines(
    value.structuredEvidence,
    'structuredEvidence',
    structuredFactLimits.maxEvidenceItems,
    structuredFactLimits.maxEvidenceItemChars,
  );
  const structuredSourceRefs = parseOptionalBoundedLines(
    value.structuredSourceRefs,
    'structuredSourceRefs',
    structuredFactLimits.maxSourceRefs,
    structuredFactLimits.maxSourceRefChars,
  );
  if (structuredSourceRefs) {
    assertSourceReferenceBoundary(
      structuredSourceRefs,
      value.kind === 'experience' ? 'Experience' : 'Finding',
    );
  }
  const sourceDigest = sha256Text(value.text);
  if (value.sourceDigest !== undefined && value.sourceDigest !== sourceDigest) {
    throw new Error('Capture envelope candidateDigest does not match the candidate text');
  }
  return {
    version: 1,
    kind: value.kind as MemoryCandidate['kind'],
    purpose: value.purpose as MemoryCandidate['purpose'],
    retention: value.retention as MemoryCandidate['retention'],
    evidence: value.evidence as MemoryCandidate['evidence'],
    confidence: value.confidence as MemoryCandidate['confidence'],
    text: value.text,
    source: value.source as MemoryCandidate['source'],
    ...(typeof value.key === 'string' ? { key: value.key } : {}),
    ...(typeof value.workstream === 'string' ? { workstream: value.workstream } : {}),
    ...(value.namespace === undefined
      ? {}
      : { namespace: value.namespace as 'global' | 'project' }),
    ...(details === undefined ? {} : { details }),
    ...(structuredEvidence === undefined ? {} : { structuredEvidence }),
    ...(structuredSourceRefs === undefined ? {} : { structuredSourceRefs }),
    sourceDigest,
    reasonCode: value.reasonCode as MemoryCandidate['reasonCode'],
  };
}

/** Strict envelope validation; the digest identity is recomputed, never trusted. */
export function parseCaptureEnvelope(value: unknown): CaptureEnvelope {
  if (!plainObject(value)) {
    throw new Error('Capture envelope must be a JSON object');
  }
  assertClosedKeys(value, ['version', 'candidate'], 'Capture envelope');
  if (value.version !== captureEnvelopeVersion) {
    throw new Error(`Capture envelope version must be ${captureEnvelopeVersion}`);
  }
  return { version: captureEnvelopeVersion, candidate: parseEnvelopeCandidate(value.candidate) };
}
