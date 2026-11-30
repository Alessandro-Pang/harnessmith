import { assertRuntimeCanMutate } from '../../../runtime.js';
import type { Io, Runtime } from '../../../types.js';
import { assertNoHighConfidenceSecret } from '../../security/secret-hygiene.js';
import { canonicalSet } from '../storage/canonical-json.js';
import {
  conclusionSemanticDigest,
  documentContentDigest,
  emptyRelevance,
  type MemoryRelevance,
  normalizeRelevance,
} from '../storage/memory-digest.js';
import { documentBodyPath, newMemoryId } from '../storage/memory-identity.js';
import { assertDisclosurePolicy, queryDocumentRows } from '../storage/storage-query.js';
import { readDocumentSources } from '../storage/storage-rows.js';
import { withStorageTransaction } from '../storage/storage-transaction.js';
import { writeValidatedDocument } from '../storage/write/write-validated.js';

/**
 * Explicit global shared finding/experience writer (WP2 T02-12). Shared memory
 * lives in the independent `global:shared` namespace with `shared` disclosure,
 * keeps sourceProject/sourceRefs/relevance, and is routed by the derived Global
 * Core. Legacy lessons are never auto-imported: the only entrance is this
 * typed writer with an explicit payload. Project candidates cannot self-promote.
 */
export interface SharedWriteOptions {
  kind: 'finding' | 'experience';
  title: string;
  conclusion: string;
  rationale?: string;
  application?: string;
  evidence: string[];
  sourceRefs: string[];
  sourceProject: string;
  relevance?: MemoryRelevance;
  json?: boolean;
}

export interface SharedWriteResult {
  version: 2;
  action: 'created' | 'updated' | 'unchanged';
  memoryId: string;
  namespace: 'global:shared';
  disclosure: 'shared';
  contentDigest: string;
  reference: string;
  operationId: string;
}

function assertSharedOptions(options: SharedWriteOptions): void {
  assertNoHighConfidenceSecret(
    [
      options.title,
      options.conclusion,
      options.rationale ?? '',
      options.application ?? '',
      options.sourceProject,
      ...options.evidence,
      ...options.sourceRefs,
    ],
    'Global shared memory',
  );
  if (!['finding', 'experience'].includes(options.kind)) {
    throw new Error(`Invalid shared memory kind: ${String(options.kind)}`);
  }
  const title = options.title.trim();
  if (!title || title.length > 200 || /[\r\n]/.test(title)) {
    throw new Error('Shared memory title must be one bounded line of 1-200 characters');
  }
  if (!options.conclusion.trim()) {
    throw new Error('Shared memory conclusion is required');
  }
  if (options.kind === 'finding' && (!options.rationale?.trim() || !options.application?.trim())) {
    throw new Error('Shared finding requires rationale and application');
  }
  if (!Array.isArray(options.evidence) || options.evidence.length === 0) {
    throw new Error('Shared memory evidence is required');
  }
  if (!Array.isArray(options.sourceRefs) || options.sourceRefs.length === 0) {
    throw new Error('Shared memory source references are required');
  }
  if (!options.sourceProject.trim() || /[\r\n]/.test(options.sourceProject)) {
    throw new Error('Shared memory sourceProject is required and must be a single line');
  }
  for (const entry of [...options.evidence, ...options.sourceRefs]) {
    if (typeof entry !== 'string' || !entry.trim() || /[\r\n]/.test(entry) || entry.length > 500) {
      throw new Error('Shared memory evidence and source references must be bounded single lines');
    }
  }
}

function renderSharedBody(options: SharedWriteOptions): string {
  const sections = [
    `# 结论\n\n${options.conclusion.trim()}`,
    ...(options.rationale?.trim() ? [`# 理由\n\n${options.rationale.trim()}`] : []),
    ...(options.application?.trim() ? [`# 应用\n\n${options.application.trim()}`] : []),
    `# 证据\n\n${options.evidence.map((item) => `- ${item.trim()}`).join('\n')}`,
    `# 来源\n\n- sourceProject: ${options.sourceProject.trim()}`,
  ];
  return `${sections.join('\n\n')}\n`;
}

export function writeGlobalShared(
  runtime: Runtime,
  options: SharedWriteOptions,
  io: Io = console,
): SharedWriteResult {
  assertRuntimeCanMutate(runtime);
  assertSharedOptions(options);
  const namespace = 'global:shared' as const;
  const disclosure = 'shared' as const;
  assertDisclosurePolicy(namespace, disclosure, 'global-shared');
  const relevance = normalizeRelevance(options.relevance ?? emptyRelevance());
  const semanticDigest = conclusionSemanticDigest(options.kind, options.conclusion);
  const result = withStorageTransaction(runtime, 'global', ({ root, db, now }) => {
    const matches = queryDocumentRows(db, {
      namespaces: [namespace],
      disclosures: [disclosure],
      limit: 256,
    }).filter((row) => row.semantic_digest === semanticDigest);
    if (matches.length > 1) {
      throw new Error(`Ambiguous shared memory identity: ${semanticDigest}`);
    }
    const existing = matches[0];
    const memoryId = existing?.memory_id ?? newMemoryId();
    const bodyPath = documentBodyPath(namespace, memoryId);
    const priorRefs = existing ? readDocumentSources(db, memoryId) : [];
    const sourceRefs = canonicalSet([...priorRefs, ...options.sourceRefs.map((ref) => ref.trim())]);
    const body = renderSharedBody(options);
    const baseMetadata = {
      schemaVersion: 2 as const,
      memoryId,
      type: options.kind,
      kind: 'distilled' as const,
      status: 'active' as const,
      title: options.title.trim(),
      summary: options.conclusion.trim().slice(0, 200),
      namespace,
      disclosure,
      relevance,
      sourceProject: options.sourceProject.trim(),
      retention: 'durable' as const,
      sourceRefs,
      createdAt: existing?.created_at ?? now,
      updatedAt: existing?.updated_at ?? now,
      bodyPath,
      semanticDigest,
    };
    if (existing) {
      const candidateDigest = documentContentDigest(
        {
          ...baseMetadata,
          revision: existing.revision + 1,
          parentContentDigest: existing.content_digest,
        },
        body,
      );
      if (candidateDigest === existing.content_digest) {
        return {
          version: 2 as const,
          action: 'unchanged' as const,
          memoryId,
          namespace,
          disclosure,
          contentDigest: existing.content_digest,
          reference: `memory:${bodyPath.replace(/\.md$/, '')}`,
          operationId: 'op_unchanged',
        };
      }
    }
    const outcome = writeValidatedDocument(
      root,
      db,
      {
        metadata: { ...baseMetadata, updatedAt: now },
        body,
        writer: 'global-shared',
        ...(existing ? { expectedRevision: existing.revision } : {}),
      },
      { now },
    );
    if (outcome.status !== 'committed') {
      throw new Error(`Global shared write did not commit: ${outcome.reasonCode}`);
    }
    return {
      version: 2 as const,
      action: outcome.action,
      memoryId,
      namespace,
      disclosure,
      contentDigest: outcome.contentDigest,
      reference: `memory:${bodyPath.replace(/\.md$/, '')}`,
      operationId: outcome.operationId,
    };
  });
  if (options.json) io.log(JSON.stringify(result, null, 2));
  else io.log(`${result.action} shared ${options.kind}: ${result.reference}`);
  return result;
}
