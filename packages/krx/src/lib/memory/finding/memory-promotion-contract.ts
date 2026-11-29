import type { DocumentRow } from '../storage/storage-rows.js';
import { findingListSection } from './finding-body.js';

export type PromotionArtifactType = 'adr' | 'docs' | 'tests' | 'schema' | 'lint' | 'ci';

export interface MemoryPromotionOptions {
  target: string;
  artifactType: PromotionArtifactType;
  owner: string;
  reason: string;
  verifier: string;
  adoptionEvidence?: string[];
}

export interface MemoryPromotionProposal {
  version: 2;
  schema: 'urn:krx-harness:schema:memory-promotion:v2';
  mode: 'proposal-only';
  memory: string;
  source: {
    kind: string;
    status: string;
    updated: string | null;
    freshness: 'current' | 'stale' | 'unknown';
    owners: string[];
  };
  target: {
    path: string;
    reference: string;
    artifactType: PromotionArtifactType;
    owner: string;
    exists: boolean;
    dirty: boolean | null;
  };
  title: string;
  description: string;
  reason: string;
  evidence: { items: string[]; sourceRefs: string[] };
  verification: { command: string; status: 'required' };
  authorization: { formalWrite: 'not-authorized-by-proposal' };
  unmetConditions: string[];
  supersedeCandidate: {
    status: 'candidate';
    memory: string;
    authoritativeTarget: string;
    evidence: string[];
    requiredLifecycle: 'owner-confirmed-typed-supersede';
  } | null;
  sourceOfTruth: false;
}

export function boundedPromotionValue(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > 500 || /\r|\n/.test(normalized)) {
    throw new Error(`Memory promotion ${label} must be a bounded single line`);
  }
  return normalized;
}

export function assertPromotionTargetType(type: PromotionArtifactType, reference: string): void {
  const path = reference.toLowerCase();
  const matches =
    (type === 'adr' && /^(?:docs\/)?adrs?\/.+\.md$/u.test(path)) ||
    (type === 'docs' && /^docs\/.+\.md$/u.test(path)) ||
    (type === 'tests' &&
      /(?:^|\/)__tests__\/.+\.[cm]?[jt]sx?$|\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path)) ||
    (type === 'schema' && /(?:^|\/)schemas?\/.+|\.schema\.(?:json|ya?ml)$/u.test(path)) ||
    (type === 'lint' &&
      /(?:^|\/)(?:biome|eslint|markdownlint|secretlint|lint)[^/]*|(?:^|\/)scripts\/[^/]*lint/u.test(
        path,
      )) ||
    (type === 'ci' && /^\.github\/workflows\/.+\.ya?ml$/u.test(path));
  if (!matches) {
    throw new Error(`Promotion artifact type ${type} does not match target: ${reference}`);
  }
}

function sourceFreshness(
  status: string,
  updatedAt: string | null,
  verificationState?: string,
): 'current' | 'stale' | 'unknown' {
  if (status === 'superseded' || status === 'archived') return 'stale';
  if (verificationState === 'stale') return 'stale';
  if (
    ['active', 'blocked', 'complete'].includes(status) &&
    typeof updatedAt === 'string' &&
    updatedAt.length > 0
  ) {
    return 'current';
  }
  return 'unknown';
}

/**
 * Schema 2 promotion source. Owners are explicit `owner:<id>` source references;
 * the remaining sourceRefs are the evidence provenance. Freshness combines the
 * lifecycle status with the device-local source verification state when present.
 */
export function promotionSourceFromDocument(
  row: DocumentRow,
  sourceRefs: string[],
  body: string,
  verificationState?: string,
) {
  const owners = sourceRefs
    .filter((reference) => reference.startsWith('owner:'))
    .map((reference) => reference.slice('owner:'.length))
    .filter((owner) => owner.trim().length > 0);
  const evidenceRefs = sourceRefs.filter((reference) => !reference.startsWith('owner:'));
  return {
    title: row.title || 'untitled',
    description: row.summary || '',
    sourceRefs: evidenceRefs,
    evidenceItems: [
      ...new Set([...findingListSection(body, '证据'), ...findingListSection(body, 'Evidence')]),
    ],
    source: {
      kind: row.type || 'unknown',
      status: row.status || 'unknown',
      updated: row.updated_at ? row.updated_at.slice(0, 10) : null,
      freshness: sourceFreshness(row.status, row.updated_at, verificationState),
      owners,
    },
  };
}
