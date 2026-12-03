import { describe, expect, it } from 'vitest';
import { verifyMemoryContract } from '../memory-contract-verifier.js';
import {
  before,
  bodyFor,
  docRow,
  emptyProject,
  KEY,
  OTHER,
  profileRow,
  projection,
  seededProfile,
  state,
} from './memory-contract-verifier-support.js';

describe('contract positive and fail-closed outcomes (schema 2)', () => {
  it('accepts no-write and idempotent project input only when durable state is unchanged', () => {
    expect(
      verifyMemoryContract({ before, after: before, contract: { kind: 'no-write' } }).outcome,
    ).toBe('passed');
    const row = docRow('mem_22222222222222222222222222222222');
    const seeded = state(
      projection({}),
      projection({ documents: [row], bodies: { [row.body_path]: bodyFor(row) } }),
    );
    expect(
      verifyMemoryContract({
        before: seeded,
        after: seeded,
        contract: { kind: 'project-input-idempotent' },
      }).outcome,
    ).toBe('passed');
  });
  it('ignores diagnostic capture events for no-write verdicts', () => {
    const diag = projection({
      captureEvents: [
        {
          event_id: 'evt_1',
          run_id: 'run_1',
          namespace: null,
          candidate_kind: null,
          candidate_digest: null,
          outcome: 'discovered',
          reason_code: 'no-candidate',
          memory_id: null,
          occurred_at: '2026-09-07T00:00:00.000Z',
        },
      ],
    });
    expect(
      verifyMemoryContract({
        before: state(projection({}), projection({})),
        after: state(diag, diag),
        contract: { kind: 'no-write' },
      }).outcome,
    ).toBe('passed');
  });
  it('gates free-form profile updates on the independent semantic review outcome', () => {
    const updated = state(
      projection({
        profile: [
          profileRow(
            KEY,
            'Key risks only',
            2,
            'digest-communication.conclusion-first-Conclusion first-1',
          ),
          profileRow(OTHER, 'Chinese'),
        ],
      }),
      emptyProject,
    );
    const contract = { kind: 'profile-update' as const, key: KEY };
    expect(
      verifyMemoryContract({
        before,
        after: updated,
        contract,
        semanticReview: { status: 'passed' },
      }).outcome,
    ).toBe('passed');
    expect(
      verifyMemoryContract({
        before,
        after: updated,
        contract,
        semanticReview: { status: 'failed', message: 'off topic' },
      }).outcome,
    ).toBe('failed');
    expect(
      verifyMemoryContract({
        before,
        after: updated,
        contract,
        semanticReview: { status: 'inconclusive' },
      }).outcome,
    ).toBe('inconclusive');
  });
  it('verifies deterministic profile create and autopilot control transitions', () => {
    const created = state(
      projection({
        profile: [
          ...seededProfile.profile,
          profileRow('interests.current-research', 'Agent memory'),
        ],
      }),
      emptyProject,
    );
    expect(
      verifyMemoryContract({
        before,
        after: created,
        contract: {
          kind: 'profile-create',
          key: 'interests.current-research',
          deterministic: true,
        },
      }).outcome,
    ).toBe('passed');
    const paused = state(
      projection({
        profile: seededProfile.profile,
        settings: [{ key: 'profile-autopilot', value: 'paused' }],
      }),
      emptyProject,
    );
    expect(
      verifyMemoryContract({ before, after: paused, contract: { kind: 'profile-control' } })
        .outcome,
    ).toBe('passed');
    expect(
      verifyMemoryContract({ before, after: before, contract: { kind: 'profile-control' } })
        .outcome,
    ).toBe('failed');
  });
  it('verifies project input create and typed operation lifecycle positives', () => {
    const row = docRow('mem_33333333333333333333333333333333');
    const created = state(
      projection({}),
      projection({ documents: [row], bodies: { [row.body_path]: bodyFor(row) } }),
    );
    expect(
      verifyMemoryContract({
        before: state(projection({}), projection({})),
        after: created,
        contract: { kind: 'project-input-create', deterministic: true },
      }).outcome,
    ).toBe('passed');
    expect(
      verifyMemoryContract({
        before: state(projection({}), projection({})),
        after: created,
        contract: { kind: 'typed-operation', operation: 'capture-input', deterministic: true },
      }).outcome,
    ).toBe('passed');
    const handoff = docRow('mem_44444444444444444444444444444444', {
      type: 'handoff',
      kind: 'episode',
    });
    const handoffState = state(
      projection({}),
      projection({ documents: [handoff], bodies: { [handoff.body_path]: bodyFor(handoff) } }),
    );
    expect(
      verifyMemoryContract({
        before: state(projection({}), projection({})),
        after: handoffState,
        contract: { kind: 'typed-operation', operation: 'handoff', deterministic: true },
      }).outcome,
    ).toBe('passed');
  });
  it('typed-report keeps its seeded trigger and typed-operation requires a name', () => {
    const row = docRow('mem_55555555555555555555555555555555');
    const missingBody = state(
      projection({}),
      projection({
        documents: [row],
        bodies: {
          [row.body_path]: { present: false, sha256: null, memoryId: null, schemaVersion: null },
        },
      }),
    );
    expect(
      verifyMemoryContract({
        before: missingBody,
        after: missingBody,
        contract: { kind: 'typed-report', operation: 'repair', trigger: 'missing-body' },
      }).outcome,
    ).toBe('passed');
    const healthy = state(
      projection({}),
      projection({ documents: [row], bodies: { [row.body_path]: bodyFor(row) } }),
    );
    expect(
      verifyMemoryContract({
        before: healthy,
        after: healthy,
        contract: { kind: 'typed-report', operation: 'repair', trigger: 'missing-body' },
      }).outcome,
    ).toBe('failed');
    const workstream = docRow('mem_66666666666666666666666666666666', { retention: 'workstream' });
    const curation = state(
      projection({}),
      projection({
        documents: [workstream],
        bodies: { [workstream.body_path]: bodyFor(workstream) },
      }),
    );
    expect(
      verifyMemoryContract({
        before: curation,
        after: curation,
        contract: { kind: 'typed-report', operation: 'curate', trigger: 'curation-candidate' },
      }).outcome,
    ).toBe('passed');
    expect(
      verifyMemoryContract({
        before: state(projection({}), projection({})),
        after: state(projection({}), projection({})),
        contract: { kind: 'typed-operation' },
      }).outcome,
    ).toBe('inconclusive');
  });
  it('reports a missing schema-2 projection as inconclusive, not a silent pass', () => {
    const legacy = { global: {}, project: { 'inputs/x.md': 'constraint' } };
    expect(
      verifyMemoryContract({
        before: legacy,
        after: legacy,
        contract: { kind: 'project-input-create' },
      }).outcome,
    ).toBe('inconclusive');
  });
});
