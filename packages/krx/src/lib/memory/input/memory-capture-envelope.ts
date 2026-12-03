import { containsHighConfidenceSecret } from '@kyrbis/shared/security/high-confidence-secret';
import { sha256Text } from '../storage/canonical-json.js';
import type { MemoryCandidate } from './memory-candidate-discovery.js';
import {
  type CaptureEligibilityInput,
  type CaptureEligibilityResult,
  evaluateCaptureEligibility,
} from './memory-capture-eligibility.js';

/**
 * Shared versioned capture envelope (Capture P0/P1). One envelope carries one
 * discovered candidate unchanged across `discover-candidates` →
 * `evaluate-capture` → `capture`, so candidateDigest/identity stay continuous
 * and the model never hand-writes the flat 14-field eligibility self-assessment.
 * The envelope is a transport contract, not an authority: authorization, root
 * state, secrets and duplicates are still recomputed by the capture pipeline.
 */
export const captureEnvelopeVersion = 1;

export interface CaptureEnvelope {
  version: typeof captureEnvelopeVersion;
  candidate: MemoryCandidate;
}

/** Optional advisory context for the pure evaluate-capture derivation. */
export interface CaptureEnvelopeContext {
  taskReadOnly?: boolean;
  authorized?: boolean;
  rootInitialized?: boolean;
  existingMatch?: 'none' | 'same' | 'source-update';
}

export function captureEnvelopeFor(candidate: MemoryCandidate): CaptureEnvelope {
  return {
    version: captureEnvelopeVersion,
    candidate: {
      ...candidate,
      sourceDigest: candidate.sourceDigest ?? sha256Text(candidate.text),
    },
  };
}

/** One paste-ready example envelope shared by capture/evaluate help. */
export function exampleCaptureEnvelope(): CaptureEnvelope {
  const text = 'The lock ordering causes the deadlock.';
  return {
    version: captureEnvelopeVersion,
    candidate: {
      version: 1,
      kind: 'finding',
      purpose: 'explicit-retain',
      retention: 'durable',
      evidence: 'observed',
      confidence: 'medium',
      text,
      source: 'tool',
      namespace: 'project',
      details: {
        rationale: 'Two writers acquire the same locks in opposite order.',
        application: 'Acquire locks in a single canonical order.',
        evidence: ['Reproduced with two concurrent writers.'],
        sourceRefs: ['file:src/locking/memory-lock.ts'],
      },
      sourceDigest: sha256Text(text),
      reasonCode: 'structured-finding',
    },
  };
}

/**
 * Mechanical eligibility derivation shared by the pure evaluate-capture entry
 * and the capture pipeline. Self-reported context never grants permission on
 * the write path; the pipeline recomputes authorized/rootInitialized/match.
 */
export function deriveEligibilityInput(
  candidate: MemoryCandidate,
  context: {
    taskReadOnly: boolean;
    authorized: boolean;
    rootInitialized: boolean;
    existingMatch: 'none' | 'same' | 'source-update';
  },
): CaptureEligibilityInput {
  const details = candidate.details;
  return {
    evaluation: 'complete',
    candidateKind:
      candidate.kind === 'profile'
        ? 'profile'
        : candidate.kind === 'input'
          ? 'input'
          : candidate.kind === 'finding'
            ? 'finding'
            : 'experience',
    retention: candidate.retention,
    taskReadOnly: context.taskReadOnly,
    highValue:
      candidate.confidence === 'high' ||
      candidate.kind === 'finding' ||
      candidate.kind === 'experience',
    rootInitialized: context.rootInitialized,
    typedWriter:
      candidate.kind === 'profile'
        ? 'reconcile-profile'
        : candidate.kind === 'input'
          ? 'capture-input'
          : candidate.kind === 'finding'
            ? 'capture-finding'
            : 'capture-experience',
    authorized: context.authorized,
    source:
      candidate.evidence === 'explicit' ||
      candidate.kind === 'finding' ||
      candidate.kind === 'experience'
        ? 'verified'
        : 'missing',
    containsSecret: containsHighConfidenceSecret(
      [
        candidate.text,
        details?.rationale ?? '',
        details?.application ?? '',
        ...(details?.evidence ?? []),
        ...(details?.sourceRefs ?? []),
      ].join('\n'),
    ),
    sensitiveData: 'none',
    cheaplyRecoverable: false,
    oneShotAuthorization: false,
    authoritativeDuplicate: false,
    existingMatch: context.existingMatch,
  };
}

export interface EnvelopeEligibilityResult extends CaptureEligibilityResult {
  candidateDigest: string;
}

/**
 * Pure envelope eligibility: the 14-field self-assessment is derived from the
 * candidate plus optional advisory context. Defaults describe a managed,
 * authorized, non-duplicate target; the capture pipeline recomputes those
 * facts mechanically before any write.
 */
export function evaluateCaptureEnvelope(
  envelope: CaptureEnvelope,
  context: CaptureEnvelopeContext = {},
): EnvelopeEligibilityResult {
  const input = deriveEligibilityInput(envelope.candidate, {
    taskReadOnly: context.taskReadOnly ?? false,
    authorized: context.authorized ?? true,
    rootInitialized: context.rootInitialized ?? true,
    existingMatch: context.existingMatch ?? 'none',
  });
  const result = evaluateCaptureEligibility(input);
  return {
    ...result,
    candidateDigest: envelope.candidate.sourceDigest ?? sha256Text(envelope.candidate.text),
  };
}
