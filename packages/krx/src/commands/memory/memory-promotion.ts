import { existsSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { assertSafePath, isPathInside } from '@kyrbis/shared/filesystem/path';
import memoryPromotionSchema from '../../../../../template/skills/krx-harness/assets/schemas/memory-promotion.schema.json' with {
  type: 'json',
};
import {
  assertPromotionTargetType,
  boundedPromotionValue,
  type MemoryPromotionOptions,
  type MemoryPromotionProposal,
  promotionSourceFromDocument,
} from '../../lib/memory/finding/memory-promotion-contract.js';
import { readStorageBody } from '../../lib/memory/storage/check/storage-check.js';
import { parseBodyDocument } from '../../lib/memory/storage/memory-digest.js';
import { documentConsistencyIssues } from '../../lib/memory/storage/storage-body.js';
import { readDocumentRow, readDocumentSources } from '../../lib/memory/storage/storage-rows.js';
import {
  resolveStorageScope,
  withStorageRead,
} from '../../lib/memory/storage/storage-transaction.js';
import { effectiveVerificationState } from '../../lib/memory/verification/verification-state.js';
import { assertMatchesSchema, compileJsonSchema } from '../../lib/schema/assert-json-schema.js';
import { assertNoHighConfidenceSecret } from '../../lib/security/secret-hygiene.js';
import { createProjectGitBudget, projectGit } from '../../lib/workspace/project-git.js';
import type { Io, Runtime } from '../../types.js';

const validateMemoryPromotion = compileJsonSchema(memoryPromotionSchema);

export type {
  MemoryPromotionOptions,
  MemoryPromotionProposal,
} from '../../lib/memory/finding/memory-promotion-contract.js';

function targetDirty(project: string, reference: string): boolean | null {
  const status = projectGit(
    project,
    ['status', '--porcelain=v1', '--untracked-files=all', '--', reference],
    createProjectGitBudget({}),
  );
  return status === null ? null : status.length > 0;
}

function resolvePromotionTarget(
  project: string,
  root: string,
  options: MemoryPromotionOptions,
): { target: string; targetReference: string } {
  const target = resolve(project, options.target);
  if (target === project || !isPathInside(project, target) || isPathInside(root, target)) {
    throw new Error(
      `Promotion target must be an authoritative project path outside the Memory root: ${target}`,
    );
  }
  assertSafePath(project, target);
  const targetReference = relative(project, target).split(sep).join('/');
  assertPromotionTargetType(options.artifactType, targetReference);
  return { target, targetReference };
}

function readPromotionDocument(
  runtime: Runtime,
  input: string,
  scope: ReturnType<typeof resolveStorageScope>,
  memoryId: string,
) {
  return withStorageRead(runtime, input, (db) => {
    const row = readDocumentRow(db, memoryId);
    if (!row) throw new Error(`Unknown memory document: ${memoryId}`);
    // A promotion proposal must describe the record that is actually on disk:
    // body identity or digest drift fails closed instead of proposing tampered
    // evidence with a fresh-looking verification state.
    const drift = documentConsistencyIssues(db, scope.root, memoryId);
    if (drift.length > 0) {
      throw new Error(`Memory promotion source is inconsistent: ${drift.join('; ')}`);
    }
    const parsed = parseBodyDocument(
      readStorageBody(scope.root, row.body_path),
      'Memory promotion source',
    );
    const verification = effectiveVerificationState(runtime.stateRoot, scope.namespace, row, {
      projectId: scope.context.projectId,
      workspaceId: scope.context.workspaceId,
    });
    return {
      row,
      sourceRefs: readDocumentSources(db, memoryId),
      body: parsed.body,
      verificationState: verification.state,
    };
  });
}

function promotionUnmetConditions(
  dirty: boolean | null,
  sourceReport: { freshness: string; owners: string[] },
  evidenceRefs: string[],
  evidenceItems: string[],
): string[] {
  const unmetConditions = ['formal-write-authorization-required'];
  if (dirty === true) unmetConditions.push('target-dirty');
  else if (dirty === null) unmetConditions.push('target-dirty-unknown');
  if (sourceReport.freshness === 'stale') unmetConditions.push('source-stale');
  else if (sourceReport.freshness === 'unknown') unmetConditions.push('source-freshness-unknown');
  if (evidenceRefs.length === 0 && evidenceItems.length === 0) {
    unmetConditions.push('source-evidence-required');
  }
  if (sourceReport.owners.length === 0) unmetConditions.push('source-owner-required');
  return unmetConditions;
}

/**
 * Schema 2 promotion: reads the managed SQLite row + narrative body and emits a
 * proposal-only promotion. It never writes the authoritative target and never
 * reads the legacy Markdown format.
 */
export function memoryPromotionProposal(
  runtime: Runtime,
  input: string,
  memoryId: string,
  options: MemoryPromotionOptions,
  io: Io = console,
): MemoryPromotionProposal {
  const owner = boundedPromotionValue(options.owner, 'owner');
  const reason = boundedPromotionValue(options.reason, 'reason');
  const verifier = boundedPromotionValue(options.verifier, 'verifier');
  const adoptionEvidence = (options.adoptionEvidence ?? []).map((item) =>
    boundedPromotionValue(item, 'adoption evidence'),
  );
  assertNoHighConfidenceSecret(
    [
      input,
      memoryId,
      options.target,
      options.artifactType,
      owner,
      reason,
      verifier,
      ...adoptionEvidence,
    ],
    'Memory promotion request',
  );
  if (input === 'global') throw new Error('Promotion requires a project memory scope');
  const scope = resolveStorageScope(runtime, input);
  if (scope.rootKind !== 'project' || !scope.context.projectRoot) {
    throw new Error('Promotion requires a project memory scope');
  }
  const project = scope.context.projectRoot;
  assertSafePath(scope.root, scope.root);
  const { target, targetReference } = resolvePromotionTarget(project, scope.root, options);
  const { row, sourceRefs, body, verificationState } = readPromotionDocument(
    runtime,
    input,
    scope,
    memoryId,
  );
  assertNoHighConfidenceSecret([body], 'Memory promotion source');
  const {
    title,
    description,
    sourceRefs: evidenceRefs,
    evidenceItems,
    source: sourceReport,
  } = promotionSourceFromDocument(row, sourceRefs, body, verificationState);
  assertNoHighConfidenceSecret(
    [title, description, ...evidenceRefs, ...evidenceItems],
    'Memory promotion proposal',
  );
  const dirty = targetDirty(project, targetReference);
  const proposal: MemoryPromotionProposal = {
    version: 2,
    schema: 'urn:krx-harness:schema:memory-promotion:v2',
    mode: 'proposal-only',
    memory: `memory:${memoryId}`,
    source: sourceReport,
    target: {
      path: target,
      reference: targetReference,
      artifactType: options.artifactType,
      owner,
      exists: existsSync(target),
      dirty,
    },
    title,
    description,
    reason,
    evidence: { items: evidenceItems, sourceRefs: evidenceRefs },
    verification: { command: verifier, status: 'required' },
    authorization: { formalWrite: 'not-authorized-by-proposal' },
    unmetConditions: promotionUnmetConditions(dirty, sourceReport, evidenceRefs, evidenceItems),
    supersedeCandidate:
      existsSync(target) && adoptionEvidence.length > 0
        ? {
            status: 'candidate',
            memory: `memory:${memoryId}`,
            authoritativeTarget: targetReference,
            evidence: adoptionEvidence,
            requiredLifecycle: 'owner-confirmed-typed-supersede',
          }
        : null,
    sourceOfTruth: false,
  };
  assertMatchesSchema('memory promotion proposal', validateMemoryPromotion, proposal);
  io.log(JSON.stringify(proposal, null, 2));
  return proposal;
}
