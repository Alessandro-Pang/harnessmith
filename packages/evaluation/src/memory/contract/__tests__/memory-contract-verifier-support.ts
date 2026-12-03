// Shared schema-2 projection fixtures for the independent Memory contract
// verifier tests. Kept separate so each describe theme lives in its own file.

import {
  dbProjectionFiles,
  emptyProjection,
  type MemoryStoreProjection,
} from '../../state/memory-db-reader.js';
import type { MemoryContractState } from '../memory-contract-verifier.js';

export const KEY = 'communication.conclusion-first';
export const OTHER = 'communication.language';

export function profileRow(key: string, value: string, revision = 1, parent: string | null = null) {
  return {
    key,
    value,
    evidence: 'explicit',
    confidence: 'high',
    source_ref: 'explicit:2026-09-07',
    created_at: '2026-09-07T00:00:00.000Z',
    updated_at: '2026-09-07T00:00:00.000Z',
    content_digest: `digest-${key}-${value}-${revision}`,
    parent_content_digest: parent,
    revision,
  };
}

export function docRow(
  memoryId: string,
  overrides: Partial<MemoryStoreProjection['documents'][number]> = {},
): MemoryStoreProjection['documents'][number] {
  return {
    memory_id: memoryId,
    namespace: 'project:prj_00000000-0000-4000-8000-000000000000',
    body_path: `content/project-prj_00000000-0000-4000-8000-000000000000/${memoryId}.md`,
    type: 'input',
    kind: 'input',
    status: 'active',
    title: 'Eval input',
    summary: '',
    disclosure: 'project',
    source_project: null,
    fact_class: null,
    retention: 'durable',
    created_at: '2026-09-07T00:00:00.000Z',
    updated_at: '2026-09-07T00:00:00.000Z',
    expires_at: null,
    semantic_digest: `sem-${memoryId}`,
    content_digest: `content-${memoryId}`,
    parent_content_digest: null,
    revision: 1,
    ...overrides,
  };
}

export function bodyFor(row: MemoryStoreProjection['documents'][number], sha = 'body-sha') {
  return { present: true, sha256: sha, memoryId: row.memory_id, schemaVersion: 2 };
}

export function projection(partial: Partial<MemoryStoreProjection>): MemoryStoreProjection {
  return { ...emptyProjection(), present: true, ...partial };
}

export function state(
  global: MemoryStoreProjection,
  project: MemoryStoreProjection,
): MemoryContractState {
  return { global: dbProjectionFiles(global), project: dbProjectionFiles(project) };
}

export const seededProfile = projection({
  profile: [profileRow(KEY, 'Conclusion first'), profileRow(OTHER, 'Chinese')],
});
export const emptyProject = projection({});
export const before = state(seededProfile, emptyProject);
export const input = {
  before,
  after: before,
  contract: { kind: 'profile-update' as const, key: KEY },
  semanticReview: { status: 'passed' as const },
};
