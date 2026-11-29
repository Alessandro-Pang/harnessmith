import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AnySchema } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { repositoryRoot } from '../records/eval-fingerprint.js';
import {
  type CapabilityMatrixContext,
  loadCapabilityMatrixContext,
} from './capability-matrix-context.js';
import { evidenceIssues, referenceIssues, statusIssues } from './capability-matrix-validation.js';

export { type CapabilityMatrixContext, loadCapabilityMatrixContext };

/**
 * Capability Matrix base contract (design 2026-11-29 §6).
 *
 * Coverage is computed per public Runtime capability and independent failure mode, never per
 * scenario count. A capability may only claim a covered status when every required verification
 * layer has real evidence; unmapped or unmeasured capabilities stay `missing`/`inconclusive`.
 * Human review (design §8.1 level 6) is expressed through the judge policy and semantic evidence
 * calibration, not as a separate mechanical layer.
 */
export const CAPABILITY_STATUSES = [
  'covered-deterministic',
  'covered-host',
  'covered-semantic',
  'not-host-required',
  'unsupported',
  'missing',
  'inconclusive',
] as const;
export type CapabilityStatus = (typeof CAPABILITY_STATUSES)[number];

export const VERIFICATION_LAYERS = [
  'static',
  'deterministic',
  'trajectory',
  'host',
  'semantic',
] as const;
export type VerificationLayer = (typeof VERIFICATION_LAYERS)[number];

type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

/** A catalog case binding; a coverage claim additionally needs an attested run record. */
export type HostEvidenceRef = {
  caseId: string;
  recordRef?: string;
  recordSha256?: string;
};

/** Rubrics that do not exist yet are declared `missing` instead of being silently omitted. */
type SemanticEvidenceRef = {
  kind: 'judge-rubric' | 'human-review';
  ref: string;
  state: 'available' | 'missing';
};

export type CapabilityEvidence = {
  deterministic: string[];
  host: HostEvidenceRef[];
  semantic: SemanticEvidenceRef[];
};

type CapabilityPolicy = {
  hosts: { ids: string[]; trigger: string };
  variants: {
    scope: 'canonical-only' | 'independent-language-risk' | 'on-demand';
    trigger: string;
  };
  trials: { minimum: number; trigger: string };
  judge: { mode: 'none' | 'advisory' | 'release-blocking'; trigger: string };
};

export type Capability = {
  capabilityId: string;
  owner: string;
  userValue: string;
  risk: RiskLevel;
  failureModes: string[];
  requiredLayers: VerificationLayer[];
  commands: string[];
  promptRuleIds: string[];
  implementationPaths: string[];
  dependencyPaths: string[];
  evidence: CapabilityEvidence;
  policy: CapabilityPolicy;
  status: CapabilityStatus;
  statusReason?: string;
};

export type CapabilityMatrix = {
  schemaVersion: 2;
  capabilities: Capability[];
};

const matrixPath = join(
  repositoryRoot,
  'packages/evaluation/catalog/coverage/capabilities.v2.json',
);
const schemaPath = join(
  repositoryRoot,
  'packages/evaluation/catalog/coverage/capabilities.schema.json',
);

/** Pure validator: schema, unique ids, real references, and fail-closed coverage claims. */
export function capabilityMatrixIssues(
  matrix: unknown,
  context: CapabilityMatrixContext,
): string[] {
  const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as AnySchema;
  const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
  if (!validate(matrix))
    return [`Capability matrix violates schema: ${JSON.stringify(validate.errors)}`];
  const typed = matrix as CapabilityMatrix;
  const ids = typed.capabilities.map((capability) => capability.capabilityId);
  const issues: string[] = [];
  if (new Set(ids).size !== ids.length)
    issues.push('Capability matrix capability ids must be unique');
  for (const capability of typed.capabilities) {
    issues.push(
      ...referenceIssues(capability, context),
      ...evidenceIssues(capability, context),
      ...statusIssues(capability),
    );
  }
  return issues;
}

export function readCapabilityMatrix(raw?: CapabilityMatrix): CapabilityMatrix {
  const matrix = raw ?? (JSON.parse(readFileSync(matrixPath, 'utf8')) as CapabilityMatrix);
  const issues = capabilityMatrixIssues(matrix, loadCapabilityMatrixContext());
  if (issues.length > 0)
    throw new Error(`Capability matrix contract failed:\n${issues.join('\n')}`);
  return matrix;
}
