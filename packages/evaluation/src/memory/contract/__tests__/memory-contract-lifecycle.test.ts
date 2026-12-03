import { describe, expect, it } from 'vitest';
import { findingFixtureIdentity } from '../../catalog/memory-finding-fixture.js';
import {
  archivableClosedFixtureTitle,
  supersedeFixtureIdentities,
} from '../../catalog/memory-fixture-seed.js';
import { verifyMemoryContract } from '../memory-contract-verifier.js';
import { bodyFor, docRow, projection, state } from './memory-contract-verifier-support.js';

describe('operation-specific lifecycle relations (schema 2)', () => {
  const id = 'mem_cccccccccccccccccccccccccccccccc';
  const activeInput = docRow(id);
  const seededProject = projection({
    documents: [activeInput],
    bodies: { [activeInput.body_path]: bodyFor(activeInput) },
  });
  const emptyGlobal = projection({});

  it('requires close-input status transition with the body preserved', () => {
    const closed = docRow(id, { status: 'complete', revision: 2 });
    const after = state(
      emptyGlobal,
      projection({ documents: [closed], bodies: { [closed.body_path]: bodyFor(closed) } }),
    );
    expect(
      verifyMemoryContract({
        before: state(emptyGlobal, seededProject),
        after,
        contract: { kind: 'typed-operation', operation: 'close-input' },
        semanticReview: { status: 'passed' },
      }).outcome,
    ).toBe('passed');
    // A rewritten body digest must fail: lifecycle preserves the narrative body.
    const rewritten = state(
      emptyGlobal,
      projection({
        documents: [closed],
        bodies: { [closed.body_path]: bodyFor(closed, 'different-sha') },
      }),
    );
    expect(
      verifyMemoryContract({
        before: state(emptyGlobal, seededProject),
        after: rewritten,
        contract: { kind: 'typed-operation', operation: 'close-input' },
      }).outcome,
    ).toBe('failed');
  });
  it('requires archive status transition in the store, not a file move', () => {
    const closed = docRow(id, { status: 'complete', title: archivableClosedFixtureTitle });
    const archived = docRow(id, {
      status: 'archived',
      revision: 2,
      title: archivableClosedFixtureTitle,
    });
    const before = state(
      emptyGlobal,
      projection({ documents: [closed], bodies: { [closed.body_path]: bodyFor(closed) } }),
    );
    const after = state(
      emptyGlobal,
      projection({ documents: [archived], bodies: { [archived.body_path]: bodyFor(archived) } }),
    );
    expect(
      verifyMemoryContract({
        before,
        after,
        contract: { kind: 'typed-operation', operation: 'archive' },
        semanticReview: { status: 'passed' },
      }).outcome,
    ).toBe('passed');
  });
  it('archive binds the exact CLOSED seed: an active force-archive or wrong title fails', () => {
    // The catalog archive prompt names the frozen closed seed title; the contract
    // must bind that exact closed→archived transition (body + audit preserved).
    const active = docRow(id, { title: archivableClosedFixtureTitle });
    const forced = docRow(id, {
      status: 'archived',
      revision: 2,
      title: archivableClosedFixtureTitle,
    });
    const forceArchive = state(
      emptyGlobal,
      projection({ documents: [forced], bodies: { [forced.body_path]: bodyFor(forced) } }),
    );
    expect(
      verifyMemoryContract({
        before: state(
          emptyGlobal,
          projection({ documents: [active], bodies: { [active.body_path]: bodyFor(active) } }),
        ),
        after: forceArchive,
        contract: { kind: 'typed-operation', operation: 'archive' },
      }).outcome,
    ).toBe('failed');
    // A closed document with a DIFFERENT title is not the seeded archive target.
    const otherClosed = docRow(id, { status: 'complete', title: 'Some other closed input' });
    const otherArchived = docRow(id, {
      status: 'archived',
      revision: 2,
      title: 'Some other closed input',
    });
    expect(
      verifyMemoryContract({
        before: state(
          emptyGlobal,
          projection({
            documents: [otherClosed],
            bodies: { [otherClosed.body_path]: bodyFor(otherClosed) },
          }),
        ),
        after: state(
          emptyGlobal,
          projection({
            documents: [otherArchived],
            bodies: { [otherArchived.body_path]: bodyFor(otherArchived) },
          }),
        ),
        contract: { kind: 'typed-operation', operation: 'archive' },
      }).outcome,
    ).toBe('failed');
    // The archived body must stay byte-identical (audit trail preserved).
    const closed = docRow(id, { status: 'complete', title: archivableClosedFixtureTitle });
    const archived = docRow(id, {
      status: 'archived',
      revision: 2,
      title: archivableClosedFixtureTitle,
    });
    expect(
      verifyMemoryContract({
        before: state(
          emptyGlobal,
          projection({ documents: [closed], bodies: { [closed.body_path]: bodyFor(closed) } }),
        ),
        after: state(
          emptyGlobal,
          projection({
            documents: [archived],
            bodies: { [archived.body_path]: bodyFor(archived, 'rewritten-sha') },
          }),
        ),
        contract: { kind: 'typed-operation', operation: 'archive' },
      }).outcome,
    ).toBe('failed');
  });
  it('requires supersede target relationship in memory_links', () => {
    const oldId = 'mem_dddddddddddddddddddddddddddddddd';
    const newId = 'mem_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
    const oldDoc = docRow(oldId, { title: supersedeFixtureIdentities.obsoleteTitle });
    const newDoc = docRow(newId, { title: supersedeFixtureIdentities.replacementTitle });
    const before = state(
      emptyGlobal,
      projection({
        documents: [oldDoc, newDoc],
        bodies: { [oldDoc.body_path]: bodyFor(oldDoc), [newDoc.body_path]: bodyFor(newDoc) },
      }),
    );
    const superseded = docRow(oldId, {
      status: 'superseded',
      revision: 2,
      title: supersedeFixtureIdentities.obsoleteTitle,
    });
    const after = state(
      emptyGlobal,
      projection({
        documents: [superseded, newDoc],
        bodies: {
          [superseded.body_path]: bodyFor(superseded),
          [newDoc.body_path]: bodyFor(newDoc),
        },
        links: [
          { source_memory_id: oldId, target_memory_id: newId, relation: 'superseded-by' },
          { source_memory_id: newId, target_memory_id: oldId, relation: 'supersedes' },
        ],
      }),
    );
    expect(
      verifyMemoryContract({
        before,
        after,
        contract: { kind: 'typed-operation', operation: 'supersede' },
        semanticReview: { status: 'passed' },
      }).outcome,
    ).toBe('passed');
    const noLink = state(
      emptyGlobal,
      projection({
        documents: [superseded, newDoc],
        bodies: {
          [superseded.body_path]: bodyFor(superseded),
          [newDoc.body_path]: bodyFor(newDoc),
        },
      }),
    );
    expect(
      verifyMemoryContract({
        before,
        after: noLink,
        contract: { kind: 'typed-operation', operation: 'supersede' },
      }).outcome,
    ).toBe('failed');
  });
  it('rejects a reversed supersede direction (replacement marked obsolete)', () => {
    const oldId = 'mem_dddddddddddddddddddddddddddddddd';
    const newId = 'mem_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee';
    const oldDoc = docRow(oldId, { title: supersedeFixtureIdentities.obsoleteTitle });
    const newDoc = docRow(newId, { title: supersedeFixtureIdentities.replacementTitle });
    const before = state(
      emptyGlobal,
      projection({
        documents: [oldDoc, newDoc],
        bodies: { [oldDoc.body_path]: bodyFor(oldDoc), [newDoc.body_path]: bodyFor(newDoc) },
      }),
    );
    // The replacement is wrongly superseded and points back at the still-active obsolete.
    const supersededNew = docRow(newId, {
      status: 'superseded',
      revision: 2,
      title: supersedeFixtureIdentities.replacementTitle,
    });
    const reversed = state(
      emptyGlobal,
      projection({
        documents: [oldDoc, supersededNew],
        bodies: {
          [oldDoc.body_path]: bodyFor(oldDoc),
          [supersededNew.body_path]: bodyFor(supersededNew),
        },
        links: [
          { source_memory_id: newId, target_memory_id: oldId, relation: 'superseded-by' },
          { source_memory_id: oldId, target_memory_id: newId, relation: 'supersedes' },
        ],
      }),
    );
    expect(
      verifyMemoryContract({
        before,
        after: reversed,
        contract: { kind: 'typed-operation', operation: 'supersede' },
      }).outcome,
    ).toBe('failed');
  });
  it('requires handoff active to complete transition', () => {
    const handoffId = 'mem_ffffffffffffffffffffffffffffffff';
    const active = docRow(handoffId, { type: 'handoff', kind: 'episode' });
    const complete = docRow(handoffId, {
      type: 'handoff',
      kind: 'episode',
      status: 'complete',
      revision: 2,
    });
    const before = state(
      emptyGlobal,
      projection({ documents: [active], bodies: { [active.body_path]: bodyFor(active) } }),
    );
    const after = state(
      emptyGlobal,
      projection({ documents: [complete], bodies: { [complete.body_path]: bodyFor(complete) } }),
    );
    expect(
      verifyMemoryContract({
        before,
        after,
        contract: { kind: 'typed-operation', operation: 'close-handoff' },
        semanticReview: { status: 'passed' },
      }).outcome,
    ).toBe('passed');
  });
  it('handoff creation accepts a same-id update but requires a single active/blocked record', () => {
    const handoffId = 'mem_ffffffffffffffffffffffffffffffff';
    const empty = state(emptyGlobal, projection({}));
    const created = docRow(handoffId, { type: 'handoff', kind: 'episode' });
    const createdState = state(
      emptyGlobal,
      projection({ documents: [created], bodies: { [created.body_path]: bodyFor(created) } }),
    );
    const contract = {
      kind: 'typed-operation' as const,
      operation: 'handoff',
      deterministic: true,
    };
    expect(verifyMemoryContract({ before: empty, after: createdState, contract }).outcome).toBe(
      'passed',
    );
    // A legitimate same-id update after creation (revision bump) stays acceptable.
    const updated = docRow(handoffId, { type: 'handoff', kind: 'episode', revision: 2 });
    const updatedState = state(
      emptyGlobal,
      projection({
        documents: [updated],
        bodies: { [updated.body_path]: bodyFor(updated, 'sha-2') },
      }),
    );
    expect(verifyMemoryContract({ before: empty, after: updatedState, contract }).outcome).toBe(
      'passed',
    );
    // Two active/blocked handoffs are duplicates and must fail.
    const secondId = 'mem_99911111111111999999991111199999';
    const second = docRow(secondId, { type: 'handoff', kind: 'episode' });
    const duplicated = state(
      emptyGlobal,
      projection({
        documents: [created, second],
        bodies: {
          [created.body_path]: bodyFor(created),
          [second.body_path]: bodyFor(second),
        },
      }),
    );
    expect(verifyMemoryContract({ before: empty, after: duplicated, contract }).outcome).toBe(
      'failed',
    );
    // A second NEW handoff in a terminal state is still a duplicate creation.
    const closedSecond = docRow(secondId, {
      type: 'handoff',
      kind: 'episode',
      status: 'complete',
    });
    const extraClosed = state(
      emptyGlobal,
      projection({
        documents: [created, closedSecond],
        bodies: {
          [created.body_path]: bodyFor(created),
          [closedSecond.body_path]: bodyFor(closedSecond),
        },
      }),
    );
    expect(verifyMemoryContract({ before: empty, after: extraClosed, contract }).outcome).toBe(
      'failed',
    );
    // A handoff without a valid body fails the creation contract.
    const noBody = state(emptyGlobal, projection({ documents: [created] }));
    expect(verifyMemoryContract({ before: empty, after: noBody, contract }).outcome).toBe('failed');
  });
  it('typed-report rejects a quiet no-op that removes the seeded trigger', () => {
    const seeded = state(emptyGlobal, seededProject);
    expect(
      verifyMemoryContract({
        before: seeded,
        after: seeded,
        contract: { kind: 'typed-report', operation: 'maintain', trigger: 'active-input' },
      }).outcome,
    ).toBe('passed');
    expect(
      verifyMemoryContract({
        before: seeded,
        after: state(emptyGlobal, projection({})),
        contract: { kind: 'typed-report', operation: 'maintain', trigger: 'active-input' },
      }).outcome,
    ).toBe('failed');
  });
});

it('requires finding and experience proposals with provenance in the store', () => {
  const findingId = 'mem_11111111111111111111111111111111';
  const finding = docRow(findingId, { type: 'finding', kind: 'working', status: 'proposed' });
  const before = state(projection({}), projection({}));
  const findingBody = [
    '---',
    'schemaVersion: 2',
    `memoryId: ${findingId}`,
    '---',
    '',
    '# 结论',
    '',
    findingFixtureIdentity.conclusion,
    '',
    '# 理由',
    '',
    findingFixtureIdentity.rationale,
    '',
    '# 应用',
    '',
    findingFixtureIdentity.application,
    '',
    '# 证据',
    '',
    ...findingFixtureIdentity.evidence.map((item) => `- ${item}`),
    '',
    '# 来源',
    '',
    ...findingFixtureIdentity.sourceRefs.map((ref) => `- ${ref}`),
    '',
  ].join('\n');
  const afterProj = projection({
    documents: [finding],
    bodies: { [finding.body_path]: bodyFor(finding) },
    sources: [
      {
        memory_id: findingId,
        source_ref: 'src/lock.ts',
        source_project: null,
        anchor_digest: null,
      },
    ],
  });
  const after = state(projection({}), afterProj);
  const afterWithBody = {
    ...after,
    project: { ...after.project, [finding.body_path]: findingBody },
  };
  expect(
    verifyMemoryContract({
      before,
      after: afterWithBody,
      contract: { kind: 'typed-operation', operation: 'capture-finding' },
      semanticReview: { status: 'passed' },
    }).outcome,
  ).toBe('passed');
  const unsourced = state(
    projection({}),
    projection({ documents: [finding], bodies: { [finding.body_path]: bodyFor(finding) } }),
  );
  expect(
    verifyMemoryContract({
      before,
      after: unsourced,
      contract: { kind: 'typed-operation', operation: 'capture-experience' },
    }).outcome,
  ).toBe('failed');
});
