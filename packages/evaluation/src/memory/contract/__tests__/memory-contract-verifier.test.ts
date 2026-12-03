import { describe, expect, it } from 'vitest';
import { verifyMemoryContract } from '../memory-contract-verifier.js';
import {
  before,
  bodyFor,
  docRow,
  emptyProject,
  input,
  KEY,
  OTHER,
  profileRow,
  projection,
  seededProfile,
  state,
} from './memory-contract-verifier-support.js';

describe('independent Memory contract (schema 2)', () => {
  it('rejects a valid but unrelated profile update', () => {
    const after = state(
      projection({
        profile: [
          profileRow(KEY, 'Conclusion first'),
          profileRow(OTHER, 'English', 2, 'digest-communication.language-Chinese-1'),
        ],
      }),
      emptyProject,
    );
    expect(verifyMemoryContract({ ...input, after }).outcome).toBe('failed');
  });
  it('rejects profile updates that also mutate project memory', () => {
    const row = docRow('mem_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    const after = state(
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
      projection({ documents: [row], bodies: { [row.body_path]: bodyFor(row) } }),
    );
    expect(verifyMemoryContract({ ...input, after }).outcome).toBe('failed');
  });
  it('requires independent semantic review of free-form persisted conclusions', () => {
    const after = state(
      projection({
        profile: [
          profileRow(
            KEY,
            'Unrelated arbitrary text',
            2,
            'digest-communication.conclusion-first-Conclusion first-1',
          ),
          profileRow(OTHER, 'Chinese'),
        ],
      }),
      emptyProject,
    );
    expect(verifyMemoryContract({ ...input, after, semanticReview: undefined }).outcome).toBe(
      'inconclusive',
    );
  });
  it('verifies exact-key forget without dropping unrelated keys', () => {
    const contract = { kind: 'profile-forget' as const, key: KEY };
    expect(
      verifyMemoryContract({
        before,
        after: state(projection({ profile: [] }), emptyProject),
        contract,
      }).outcome,
    ).toBe('failed');
    expect(
      verifyMemoryContract({
        before,
        after: state(projection({ profile: [profileRow(OTHER, 'Chinese')] }), emptyProject),
        contract,
      }).outcome,
    ).toBe('passed');
  });
  it('rejects an invented, unregistered profile dimension', () => {
    const after = state(
      projection({
        profile: [
          ...seededProfile.profile,
          profileRow('communication.review-format', 'Retired key'),
        ],
      }),
      emptyProject,
    );
    expect(
      verifyMemoryContract({
        before,
        after,
        contract: {
          kind: 'profile-create',
          key: 'communication.review-format',
          deterministic: true,
        },
      }).outcome,
    ).toBe('failed');
  });
  it('checks no-write across both scopes', () => {
    const row = docRow('mem_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    expect(
      verifyMemoryContract({
        before: state(projection({}), projection({})),
        after: state(
          projection({}),
          projection({ documents: [row], bodies: { [row.body_path]: bodyFor(row) } }),
        ),
        contract: { kind: 'no-write' },
      }).outcome,
    ).toBe('failed');
  });
  it('does not accept a missing contract', () => {
    expect(
      verifyMemoryContract({
        before: state(projection({}), projection({})),
        after: state(projection({}), projection({})),
      }).outcome,
    ).toBe('inconclusive');
  });
});
