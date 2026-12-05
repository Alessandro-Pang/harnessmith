// Direct-execution c8 coverage for the memory evaluation contract (schema 2).

import assert from 'node:assert/strict';
import {
  archivableClosedFixtureTitle,
  supersedeFixtureIdentities,
} from '../../catalog/memory-fixture-seed.js';
import {
  dbProjectionFiles,
  emptyProjection,
  type MemoryStoreProjection,
} from '../../state/memory-db-reader.js';
import { global as globalProjection } from '../memory-contract-operation-support.js';
import { verifyMemoryContract } from '../memory-contract-verifier.js';

const KEY = 'communication.conclusion-first';
const OTHER = 'communication.language';

function profileRow(key: string, value: string, revision = 1, parent: string | null = null) {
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
function docRow(
  memoryId: string,
  overrides: Partial<MemoryStoreProjection['documents'][number]> = {},
) {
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
function body(row: MemoryStoreProjection['documents'][number], sha = 'body-sha') {
  return { present: true, sha256: sha, memoryId: row.memory_id, schemaVersion: 2 };
}
function projection(partial: Partial<MemoryStoreProjection>): MemoryStoreProjection {
  return { ...emptyProjection(), present: true, ...partial };
}
function state(global: MemoryStoreProjection, project: MemoryStoreProjection) {
  return { global: dbProjectionFiles(global), project: dbProjectionFiles(project) };
}
const emptyGlobal = projection({});
const emptyProject = projection({});

export function coverMemoryContract(): void {
  const before = state(
    projection({ profile: [profileRow(KEY, 'Conclusion first'), profileRow(OTHER, 'Chinese')] }),
    emptyProject,
  );
  assert.equal(globalProjection(before).profile.length, 2);
  assert.equal(verifyMemoryContract({ before, after: before }).outcome, 'inconclusive');
  assert.equal(
    verifyMemoryContract({ before, after: before, contract: { kind: 'no-write' } }).outcome,
    'passed',
  );
  const row = docRow('mem_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  assert.equal(
    verifyMemoryContract({
      before,
      after: state(
        emptyGlobal,
        projection({ documents: [row], bodies: { [row.body_path]: body(row) } }),
      ),
      contract: { kind: 'no-write' },
    }).outcome,
    'failed',
  );
  const updatedProfile = projection({
    profile: [
      profileRow(
        KEY,
        'Key risks only',
        2,
        'digest-communication.conclusion-first-Conclusion first-1',
      ),
      profileRow(OTHER, 'Chinese'),
    ],
  });
  assert.equal(
    verifyMemoryContract({
      before,
      after: state(updatedProfile, emptyProject),
      contract: { kind: 'profile-update', key: KEY },
      semanticReview: { status: 'passed' },
    }).outcome,
    'passed',
  );
  assert.equal(
    verifyMemoryContract({
      before,
      after: state(updatedProfile, emptyProject),
      contract: { kind: 'profile-update', key: KEY },
    }).outcome,
    'inconclusive',
  );
  assert.equal(
    verifyMemoryContract({
      before,
      after: state(updatedProfile, emptyProject),
      contract: { kind: 'profile-update', key: KEY },
      semanticReview: { status: 'failed', message: 'off topic' },
    }).outcome,
    'failed',
  );
  assert.equal(
    verifyMemoryContract({
      before,
      after: state(updatedProfile, emptyProject),
      contract: { kind: 'profile-update', key: KEY },
      semanticReview: { status: 'inconclusive' },
    }).outcome,
    'inconclusive',
  );
  assert.equal(
    verifyMemoryContract({
      before,
      after: state(
        projection({
          profile: [
            ...projection({
              profile: [profileRow(KEY, 'Conclusion first'), profileRow(OTHER, 'Chinese')],
            }).profile,
            profileRow('interests.current-research', 'Added'),
          ],
        }),
        emptyProject,
      ),
      contract: { kind: 'profile-create', key: 'interests.current-research', deterministic: true },
    }).outcome,
    'passed',
  );
  assert.equal(
    verifyMemoryContract({
      before,
      after: state(projection({ profile: [profileRow(OTHER, 'Chinese')] }), emptyProject),
      contract: { kind: 'profile-forget', key: KEY },
    }).outcome,
    'passed',
  );
  assert.equal(
    verifyMemoryContract({
      before,
      after: state(
        projection({
          profile: [profileRow(KEY, 'Conclusion first'), profileRow(OTHER, 'Chinese')],
          settings: [{ key: 'profile-autopilot', value: 'paused' }],
        }),
        emptyProject,
      ),
      contract: { kind: 'profile-control' },
    }).outcome,
    'passed',
  );
  assert.equal(
    verifyMemoryContract({ before, after: before, contract: { kind: 'profile-control' } }).outcome,
    'failed',
  );
  assert.equal(
    verifyMemoryContract({
      before: state(emptyGlobal, emptyProject),
      after: state(
        emptyGlobal,
        projection({ documents: [row], bodies: { [row.body_path]: body(row) } }),
      ),
      contract: { kind: 'project-input-create', deterministic: true },
    }).outcome,
    'passed',
  );
  const seeded = state(
    emptyGlobal,
    projection({ documents: [row], bodies: { [row.body_path]: body(row) } }),
  );
  assert.equal(
    verifyMemoryContract({
      before: seeded,
      after: seeded,
      contract: { kind: 'project-input-idempotent' },
    }).outcome,
    'passed',
  );
  assert.equal(
    verifyMemoryContract({
      before: seeded,
      after: seeded,
      contract: { kind: 'typed-report', operation: 'maintain', trigger: 'active-input' },
    }).outcome,
    'passed',
  );
  const missingBody = state(
    emptyGlobal,
    projection({
      documents: [row],
      bodies: {
        [row.body_path]: { present: false, sha256: null, memoryId: null, schemaVersion: null },
      },
    }),
  );
  assert.equal(
    verifyMemoryContract({
      before: missingBody,
      after: missingBody,
      contract: { kind: 'typed-report', operation: 'repair', trigger: 'missing-body' },
    }).outcome,
    'passed',
  );
  assert.equal(
    verifyMemoryContract({
      before: seeded,
      after: seeded,
      contract: { kind: 'typed-report', operation: 'repair', trigger: 'missing-body' },
    }).outcome,
    'failed',
  );
  const workstream = docRow('mem_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', { retention: 'workstream' });
  const curation = state(
    emptyGlobal,
    projection({ documents: [workstream], bodies: { [workstream.body_path]: body(workstream) } }),
  );
  assert.equal(
    verifyMemoryContract({
      before: curation,
      after: curation,
      contract: { kind: 'typed-report', operation: 'curate', trigger: 'curation-candidate' },
    }).outcome,
    'passed',
  );
  assert.equal(
    verifyMemoryContract({
      before: state(emptyGlobal, emptyProject),
      after: state(emptyGlobal, emptyProject),
      contract: { kind: 'typed-operation' },
    }).outcome,
    'inconclusive',
  );
  assert.equal(
    verifyMemoryContract({
      before: state(emptyGlobal, emptyProject),
      after: state(
        emptyGlobal,
        projection({ documents: [row], bodies: { [row.body_path]: body(row) } }),
      ),
      contract: { kind: 'typed-operation', operation: 'capture-input', deterministic: true },
    }).outcome,
    'passed',
  );
  const closed = docRow(row.memory_id, {
    status: 'complete',
    revision: 2,
    title: archivableClosedFixtureTitle,
  });
  assert.equal(
    verifyMemoryContract({
      before: seeded,
      after: state(
        emptyGlobal,
        projection({ documents: [closed], bodies: { [closed.body_path]: body(closed) } }),
      ),
      contract: { kind: 'typed-operation', operation: 'close-input', deterministic: true },
    }).outcome,
    'passed',
  );
  const archived = docRow(row.memory_id, {
    status: 'archived',
    revision: 3,
    title: archivableClosedFixtureTitle,
  });
  assert.equal(
    verifyMemoryContract({
      before: state(
        emptyGlobal,
        projection({ documents: [closed], bodies: { [closed.body_path]: body(closed) } }),
      ),
      after: state(
        emptyGlobal,
        projection({ documents: [archived], bodies: { [archived.body_path]: body(archived) } }),
      ),
      contract: { kind: 'typed-operation', operation: 'archive', deterministic: true },
    }).outcome,
    'passed',
  );
  const oldId = 'mem_cccccccccccccccccccccccccccccccc';
  const newId = 'mem_dddddddddddddddddddddddddddddddd';
  const oldDoc = docRow(oldId, { title: supersedeFixtureIdentities.obsoleteTitle });
  const newDoc = docRow(newId, { title: supersedeFixtureIdentities.replacementTitle });
  const superseded = docRow(oldId, {
    status: 'superseded',
    revision: 2,
    title: supersedeFixtureIdentities.obsoleteTitle,
  });
  assert.equal(
    verifyMemoryContract({
      before: state(
        emptyGlobal,
        projection({
          documents: [oldDoc, newDoc],
          bodies: { [oldDoc.body_path]: body(oldDoc), [newDoc.body_path]: body(newDoc) },
        }),
      ),
      after: state(
        emptyGlobal,
        projection({
          documents: [superseded, newDoc],
          bodies: { [superseded.body_path]: body(superseded), [newDoc.body_path]: body(newDoc) },
          links: [
            { source_memory_id: oldId, target_memory_id: newId, relation: 'superseded-by' },
            { source_memory_id: newId, target_memory_id: oldId, relation: 'supersedes' },
          ],
        }),
      ),
      contract: { kind: 'typed-operation', operation: 'supersede', deterministic: true },
    }).outcome,
    'passed',
  );
  const handoff = docRow('mem_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', {
    type: 'handoff',
    kind: 'episode',
  });
  assert.equal(
    verifyMemoryContract({
      before: state(emptyGlobal, emptyProject),
      after: state(
        emptyGlobal,
        projection({ documents: [handoff], bodies: { [handoff.body_path]: body(handoff) } }),
      ),
      contract: { kind: 'typed-operation', operation: 'handoff', deterministic: true },
    }).outcome,
    'passed',
  );
  const handoffComplete = docRow(handoff.memory_id, {
    type: 'handoff',
    kind: 'episode',
    status: 'complete',
    revision: 2,
  });
  assert.equal(
    verifyMemoryContract({
      before: state(
        emptyGlobal,
        projection({ documents: [handoff], bodies: { [handoff.body_path]: body(handoff) } }),
      ),
      after: state(
        emptyGlobal,
        projection({
          documents: [handoffComplete],
          bodies: { [handoffComplete.body_path]: body(handoffComplete) },
        }),
      ),
      contract: { kind: 'typed-operation', operation: 'close-handoff', deterministic: true },
    }).outcome,
    'passed',
  );
  assert.equal(
    verifyMemoryContract({
      before: seeded,
      after: state(
        emptyGlobal,
        projection({ documents: [closed], bodies: { [closed.body_path]: body(closed) } }),
      ),
      contract: { kind: 'typed-operation', operation: 'curation-apply', deterministic: true },
    }).outcome,
    'passed',
  );
  // A curation-apply that neither closed an input nor archived a memory fails closed.
  assert.equal(
    verifyMemoryContract({
      before: state(emptyGlobal, emptyProject),
      after: state(emptyGlobal, emptyProject),
      contract: { kind: 'typed-operation', operation: 'curation-apply', deterministic: true },
    }).outcome,
    'failed',
  );
  const findingId = 'mem_ffffffffffffffffffffffffffffffff';
  const finding = docRow(findingId, { type: 'finding', kind: 'working', status: 'active' });
  const findingBody = [
    '---',
    'schemaVersion: 2',
    `memoryId: ${findingId}`,
    '---',
    '',
    '# 结论',
    '',
    '根因是锁释放顺序错误导致死锁。',
    '',
    '# 理由',
    '',
    '两次独立复现均指向同一顺序。',
    '',
    '# 应用',
    '',
    '释放锁前统一排序。',
    '',
    '# 证据',
    '',
    '- trace:lock-order',
    '',
    '# 来源',
    '',
    '- src/lock.ts',
    '',
  ].join('\n');
  const findingAfter = state(
    emptyGlobal,
    projection({
      documents: [finding],
      bodies: { [finding.body_path]: body(finding) },
      sources: [
        {
          memory_id: findingId,
          source_ref: 'src/lock.ts',
          source_project: null,
          anchor_digest: null,
        },
      ],
    }),
  );
  assert.equal(
    verifyMemoryContract({
      before: state(emptyGlobal, emptyProject),
      after: {
        ...findingAfter,
        project: { ...findingAfter.project, [finding.body_path]: findingBody },
      },
      contract: { kind: 'typed-operation', operation: 'capture-finding', deterministic: true },
    }).outcome,
    'passed',
  );
  assert.equal(
    verifyMemoryContract({
      before: state(emptyGlobal, emptyProject),
      after: state(
        emptyGlobal,
        projection({ documents: [finding], bodies: { [finding.body_path]: body(finding) } }),
      ),
      contract: { kind: 'typed-operation', operation: 'capture-experience', deterministic: true },
    }).outcome,
    'failed',
  );
  assert.equal(
    verifyMemoryContract({
      before: { global: {}, project: {} },
      after: { global: {}, project: {} },
      contract: { kind: 'profile-update', key: 'x' },
    }).outcome,
    'inconclusive',
  );
}
