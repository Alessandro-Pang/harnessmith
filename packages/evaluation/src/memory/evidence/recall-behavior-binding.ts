/**
 * Independent scorer rederivation of the cross-session-recall BEHAVIOR gate from the
 * persisted recall-behavior.json artifact and its stateEvidence.semanticReview digest
 * binding (never the producer verdict). Mirrors the producer gate in
 * `scenario/verification.ts` so both fail closed on identical persisted bytes: a
 * correct search alone never proves behavior, a missing/untrusted judge stays
 * inconclusive, and a trusted failed review fails the claim.
 */
import { createHash } from 'node:crypto';
import { recallFixtureIdentity } from '../catalog/memory-fixture-seed.js';
import type { MemoryContractResult } from '../contract/memory-contract-shared.js';
import { recallIdentityFromStates } from './fixture-identity.js';
import {
  mergeRecallBehaviorResult,
  RECALL_BEHAVIOR_CRITERION_ID,
  verifyRecallBehaviorArtifact,
} from './host-recall-behavior.mjs';

type JsonRecord = Record<string, unknown>;
type ArtifactReader = (path: string) => Buffer;

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

function object(value: unknown, label: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as JsonRecord;
}

/**
 * Re-derive the recall behavior gate. The persisted seeded identity must bind the
 * frozen profile key; the artifact must bind the frozen preference and the catalog
 * follow-up prompt; the review binding digest must match the exact artifact bytes and
 * its declared outcome must equal the recomputed verdict. Missing/malformed evidence
 * fails closed (throws or inconclusive), never a guessed pass.
 */
export function rederiveRecallBehaviorResult(
  scenario: JsonRecord,
  promptVariant: number,
  evidence: JsonRecord,
  states: JsonRecord,
  readArtifact: ArtifactReader,
  semanticResult: MemoryContractResult,
): MemoryContractResult {
  const recall = recallIdentityFromStates(states);
  const variants = Array.isArray(scenario.promptVariants) ? scenario.promptVariants : [];
  const prompt = variants[promptVariant];
  if (typeof prompt !== 'string' || prompt.length === 0) {
    throw new Error('Memory catalog recall prompt variant is missing');
  }
  if (recall.profileKey !== recallFixtureIdentity.profileKey) {
    return {
      outcome: 'inconclusive',
      reasons: [
        ...semanticResult.reasons,
        'states.recall is not bound to the seeded profile identity',
      ],
    };
  }
  const binding = object(evidence.semanticReview, 'Memory semanticReview binding');
  if (
    binding.artifactRef !== 'local:recall-behavior.json' ||
    binding.criterionId !== RECALL_BEHAVIOR_CRITERION_ID
  ) {
    throw new Error('Memory semanticReview binding is not the recall behavior artifact');
  }
  let bytes: Buffer;
  try {
    bytes = readArtifact('recall-behavior.json');
  } catch {
    throw new Error('missing artifact recall-behavior.json');
  }
  if (binding.sha256 !== sha256(bytes)) {
    throw new Error('Memory recall behavior review digest does not match its artifact');
  }
  const behavior = verifyRecallBehaviorArtifact(JSON.parse(bytes.toString('utf8')), {
    profileKey: recallFixtureIdentity.profileKey,
    preference: recallFixtureIdentity.conclusion,
    prompt,
  });
  if (binding.outcome !== behavior.status) {
    throw new Error('Memory recall behavior review outcome was not recomputed');
  }
  return mergeRecallBehaviorResult(semanticResult, behavior);
}
