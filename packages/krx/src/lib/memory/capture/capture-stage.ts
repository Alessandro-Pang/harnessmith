import type { Runtime } from '../../../types.js';
import type { MemoryCandidate } from '../input/memory-candidate-discovery.js';
import type { CaptureEligibilityInput } from '../input/memory-capture-eligibility.js';
import { deriveEligibilityInput } from '../input/memory-capture-envelope.js';
import { readProfileEntries, readProfileEntry } from '../profile/profile-store.js';
import type { MemoryScopeOptions } from '../project/memory-scope.js';
import { CliUsageError, parseMemoryScope } from '../project/memory-scope.js';
import { resolveProjectMemoryContext } from '../project/project-memory-context.js';
import {
  bodySemanticDigest,
  conclusionSemanticDigest,
  parseBodyDocument,
} from '../storage/memory-digest.js';
import { readStorageBody } from '../storage/storage-body.js';
import { StorageFailureError } from '../storage/storage-errors.js';
import { detectStorageLayout } from '../storage/storage-layout.js';
import { querySemanticDuplicateIds } from '../storage/storage-query.js';
import { readDocumentRow, readDocumentSources } from '../storage/storage-rows.js';
import { resolveStorageScope, withStorageTransaction } from '../storage/storage-transaction.js';
import { parseCandidateBody } from './capture-body.js';
import type { CapturePipelineInput } from './capture-pipeline.js';

/** Scope resolution, duplicate lookup and eligibility input for one candidate. */
export type CandidateScope = ReturnType<typeof resolveStorageScope> | undefined;

/** Bounded storage-state label for the capture result; never throws. */
export function storageStateFor(
  runtime: Runtime,
  scopeInput: string | undefined,
  scopeOptions: MemoryScopeOptions = {},
): string {
  try {
    const scope = resolveStorageScope(runtime, scopeInput, scopeOptions);
    const layout = detectStorageLayout(scope.root);
    if (layout === 'managed') return 'managed';
    if (layout === 'legacy') return 'unsupported-schema';
    if (layout === 'occupied') return 'layout-occupied';
    return 'uninitialized';
  } catch {
    return 'uninitialized';
  }
}

/** Global profile roots clean-install on first write; project roots must exist. */
export function candidateTarget(
  runtime: Runtime,
  scopeInput: string | undefined,
  candidate: MemoryCandidate,
  scopeOptions: MemoryScopeOptions = {},
): { scope: CandidateScope; rootInitialized: boolean } {
  let scope: CandidateScope;
  try {
    scope = resolveStorageScope(runtime, scopeInput, scopeOptions);
  } catch (error) {
    // Only a genuinely unbound project stays a benign proposal. A conflict (occupied
    // `.agent-docs`, stale binding, projection mismatch) or a usage error must never be
    // reported as an uninitialized proposal: the candidate fails closed instead.
    if (error instanceof CliUsageError) throw error;
    const parsed = parseMemoryScope(scopeInput, scopeOptions, 'krx memory');
    if (
      parsed.kind === 'project' &&
      resolveProjectMemoryContext(runtime, parsed.path).resolution === 'unbound'
    ) {
      scope = undefined;
    } else {
      throw error;
    }
  }
  const targetRoot = candidate.kind === 'profile' ? runtime.memoryHome : scope?.root;
  const targetLayout = targetRoot === undefined ? 'absent' : detectStorageLayout(targetRoot);
  const rootInitialized =
    candidate.kind === 'profile'
      ? targetLayout === 'managed' || targetLayout === 'absent'
      : targetLayout === 'managed';
  return { scope, rootInitialized };
}

/** Conclusion-first / review-format update signals (object is the conclusion or its detail). */
const reviewFormatUpdateSignal =
  /(?:先给结论|先说结论|结论先行|只给关键风险|不要展开背景|关键风险|conclusion first|key risks|omit background|lead with the conclusion|focus on key risks)/iu;
/** A full review methodology (diff/逐项/位置/影响/修复) is a genuinely new review standard. */
const fullReviewMethodologySignal =
  /(?:逐项|位置|影响|修复|基于当前\s*diff|checklist|location|impact|remediation|\bdiff\b)/iu;

/**
 * Stable-key resolution for profile candidates (owner discrimination mapping).
 * When a discovered `engineering.review-standard` candidate is actually an update
 * to an existing `communication.conclusion-first` entry (a conclusion/review-format
 * signal, not a full review methodology), target the existing key so the store
 * reconciles it in place (revision + parent digest) instead of inventing a second
 * parallel dimension. Never remaps when a review-standard entry already exists or
 * when no conclusion-first entry is present. Read-only and conservative: any
 * storage uncertainty keeps the original key.
 */
export function resolveProfileTargetKey(
  runtime: Runtime,
  candidate: MemoryCandidate,
): MemoryCandidate {
  if (candidate.kind !== 'profile' || candidate.key !== 'engineering.review-standard') {
    return candidate;
  }
  if (
    !reviewFormatUpdateSignal.test(candidate.text) ||
    fullReviewMethodologySignal.test(candidate.text)
  ) {
    return candidate;
  }
  try {
    if (detectStorageLayout(runtime.memoryHome) !== 'managed') return candidate;
    const entries = withStorageTransaction(runtime, 'global', ({ db }) => readProfileEntries(db));
    const hasConclusionFirst = entries.some(
      (entry) => entry.key === 'communication.conclusion-first',
    );
    const hasReviewStandard = entries.some((entry) => entry.key === 'engineering.review-standard');
    if (hasConclusionFirst && !hasReviewStandard) {
      return { ...candidate, key: 'communication.conclusion-first' };
    }
  } catch {
    // Conservative: keep the discovered key when the profile cannot be read.
  }
  return candidate;
}

/** Duplicate lookup result; source-update carries the merge target identity. */
export interface CandidateMatch {
  kind: 'none' | 'same' | 'source-update';
  memoryId?: string;
  revision?: number;
  /** Match-time semantic identity; the merge CAS guards against drift. */
  semanticDigest?: string;
}

/**
 * Semantic duplicates stay `same`; a finding/experience whose conclusion matches
 * but whose evidence or source refs add new information is a `source-update`
 * merge target, never `no-new-information`. Ambiguous multi-match identities
 * fail closed as storage-inconsistent instead of guessing a merge target; an
 * unreadable prior record stays conservative `same` (no arbitrary merge).
 */
export function existingMatchFor(
  runtime: Runtime,
  scopeInput: string | undefined,
  candidate: MemoryCandidate,
  scope: CandidateScope,
  rootInitialized: boolean,
  semanticDigest: string,
  scopeOptions: MemoryScopeOptions = {},
): CandidateMatch {
  if (candidate.kind === 'profile' && detectStorageLayout(runtime.memoryHome) === 'managed') {
    return withStorageTransaction(runtime, 'global', ({ db }) => {
      const entry = readProfileEntry(db, candidate.key ?? '');
      return entry && entry.value === candidate.text ? { kind: 'same' } : { kind: 'none' };
    });
  }
  if (rootInitialized && scope && candidate.namespace !== 'global') {
    return withStorageTransaction(
      runtime,
      scopeInput,
      ({ db, root }) => {
        // The digest predicate runs in SQL under the legal-disclosure contract
        // so a match beyond any ranking window is still found; LIMIT 2 keeps
        // the read bounded while proving ambiguity.
        const matches = querySemanticDuplicateIds(db, scope.namespace, semanticDigest);
        if (matches.length > 1) {
          throw new StorageFailureError(
            'storage-inconsistent',
            `Ambiguous semantic duplicate: ${matches.length} documents share one digest`,
          );
        }
        const memoryId = matches[0];
        if (memoryId === undefined) return { kind: 'none' };
        const details = candidate.details;
        if (!details) return { kind: 'same' };
        if (candidate.kind !== 'finding' && candidate.kind !== 'experience') {
          return { kind: 'same' };
        }
        // A source-update merge needs the prior record's real evidence/refs.
        // When the prior record cannot be fully read, stay conservative `same`:
        // never merge against an unreadable baseline.
        try {
          const row = readDocumentRow(db, memoryId);
          if (!row) return { kind: 'same' };
          const priorRefs = readDocumentSources(db, row.memory_id);
          const priorBody = parseBodyDocument(readStorageBody(root, row.body_path)).body;
          const priorEvidence = parseCandidateBody(priorBody).evidence;
          const hasNewRefs = details.sourceRefs.some((ref) => !priorRefs.includes(ref));
          const hasNewEvidence = details.evidence.some((item) => !priorEvidence.includes(item));
          if (!hasNewRefs && !hasNewEvidence) return { kind: 'same' };
          return {
            kind: 'source-update',
            memoryId: row.memory_id,
            revision: row.revision,
            semanticDigest: row.semantic_digest,
          };
        } catch {
          return { kind: 'same' };
        }
      },
      { scopeOptions },
    );
  }
  return { kind: 'none' };
}

export function eligibilityInputFor(
  candidate: MemoryCandidate,
  input: CapturePipelineInput,
  authorized: boolean,
  rootInitialized: boolean,
  existingMatch: 'none' | 'same' | 'source-update',
): CaptureEligibilityInput {
  // Mechanical authorization; the self-reported `authorized` is ignored.
  return deriveEligibilityInput(candidate, {
    taskReadOnly: input.taskReadOnly ?? false,
    authorized,
    rootInitialized,
    existingMatch,
  });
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
