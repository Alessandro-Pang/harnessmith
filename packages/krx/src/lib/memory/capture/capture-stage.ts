import { containsHighConfidenceSecret } from '@kyrbis/shared/security/high-confidence-secret';
import type { Runtime } from '../../../types.js';
import type { MemoryCandidate } from '../input/memory-candidate-discovery.js';
import type { CaptureEligibilityInput } from '../input/memory-capture-eligibility.js';
import { readProfileEntry } from '../profile/profile-store.js';
import { bodySemanticDigest, conclusionSemanticDigest } from '../storage/memory-digest.js';
import { StorageFailureError } from '../storage/storage-errors.js';
import { detectStorageLayout } from '../storage/storage-layout.js';
import { querySemanticDuplicateIds } from '../storage/storage-query.js';
import { resolveStorageScope, withStorageTransaction } from '../storage/storage-transaction.js';
import type { CapturePipelineInput } from './capture-pipeline.js';

/** Scope resolution, duplicate lookup and eligibility input for one candidate. */
export type CandidateScope = ReturnType<typeof resolveStorageScope> | undefined;

/** Global profile roots clean-install on first write; project roots must exist. */
export function candidateTarget(
  runtime: Runtime,
  scopeInput: string,
  candidate: MemoryCandidate,
): { scope: CandidateScope; rootInitialized: boolean } {
  let scope: CandidateScope;
  try {
    scope = resolveStorageScope(runtime, scopeInput);
  } catch {
    scope = undefined;
  }
  const targetRoot = candidate.kind === 'profile' ? runtime.memoryHome : scope?.root;
  const targetLayout = targetRoot === undefined ? 'absent' : detectStorageLayout(targetRoot);
  const rootInitialized =
    candidate.kind === 'profile'
      ? targetLayout === 'managed' || targetLayout === 'absent'
      : targetLayout === 'managed';
  return { scope, rootInitialized };
}

export function existingMatchFor(
  runtime: Runtime,
  scopeInput: string,
  candidate: MemoryCandidate,
  scope: CandidateScope,
  rootInitialized: boolean,
  semanticDigest: string,
): 'none' | 'same' | 'source-update' {
  if (candidate.kind === 'profile' && detectStorageLayout(runtime.memoryHome) === 'managed') {
    return withStorageTransaction(runtime, 'global', ({ db }) => {
      const entry = readProfileEntry(db, candidate.key ?? '');
      return entry && entry.value === candidate.text ? 'same' : 'none';
    });
  }
  if (rootInitialized && scope && candidate.namespace !== 'global') {
    return withStorageTransaction(runtime, scopeInput, ({ db }) => {
      const matches = querySemanticDuplicateIds(db, scope.namespace, semanticDigest);
      if (matches.length > 1) {
        throw new StorageFailureError(
          'storage-inconsistent',
          `Ambiguous semantic duplicate: ${matches.length} documents share one digest`,
        );
      }
      return matches.length === 1 ? 'same' : 'none';
    });
  }
  return 'none';
}

export function eligibilityInputFor(
  candidate: MemoryCandidate,
  input: CapturePipelineInput,
  authorized: boolean,
  rootInitialized: boolean,
  existingMatch: 'none' | 'same' | 'source-update',
): CaptureEligibilityInput {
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
    taskReadOnly: input.taskReadOnly ?? false,
    highValue:
      candidate.confidence === 'high' ||
      candidate.kind === 'finding' ||
      candidate.kind === 'experience',
    rootInitialized,
    typedWriter:
      candidate.kind === 'profile'
        ? 'reconcile-profile'
        : candidate.kind === 'input'
          ? 'capture-input'
          : candidate.kind === 'finding'
            ? 'capture-finding'
            : 'capture-experience',
    // Mechanical authorization; the self-reported `authorized` is ignored.
    authorized,
    source:
      candidate.evidence === 'explicit' ||
      candidate.kind === 'finding' ||
      candidate.kind === 'experience'
        ? 'verified'
        : 'missing',
    containsSecret: containsHighConfidenceSecret(candidate.text),
    sensitiveData: 'none',
    cheaplyRecoverable: false,
    oneShotAuthorization: false,
    authoritativeDuplicate: false,
    existingMatch,
  };
}

const eligibilityReasonMap: Record<string, string> = {
  'memory-root-uninitialized': 'uninitialized',
  'typed-writer-unavailable': 'writer-unavailable',
  'typed-writer-mismatch': 'writer-unavailable',
  'semantic-duplicate': 'no-new-information',
  'cheaply-recoverable-current-state': 'cheaply-recoverable',
  'authoritative-fact-duplicate': 'authoritative-duplicate',
  'source-missing': 'insufficient-evidence',
  'source-inferred-only': 'insufficient-evidence',
  'one-shot-authorization': 'one-shot',
  'authorization-missing': 'authorization-missing',
  'secret-detected': 'secret-detected',
};

export function mappedReason(code: string): string {
  return eligibilityReasonMap[code] ?? code;
}

export function candidateSemanticDigest(candidate: MemoryCandidate): string {
  if (candidate.kind === 'profile') return conclusionSemanticDigest('profile', candidate.text);
  if (candidate.kind === 'input') return bodySemanticDigest('input', candidate.text);
  return conclusionSemanticDigest(candidate.kind, candidate.text);
}
