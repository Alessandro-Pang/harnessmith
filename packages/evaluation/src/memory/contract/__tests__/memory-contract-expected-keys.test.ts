/**
 * Expected-key set contract for profile-create (schema 2): a scenario whose prompt
 * asks for several durable dimensions declares the COMPLETE expected key set and the
 * oracle compares it against the independently observed new keys. Missing, extra, or
 * wrong keys fail with the REAL keys in the reasons — never a synthesized sentinel.
 * Single-key contracts keep their existing behavior. Pure fixtures; no model/network.
 */
import { describe, expect, it } from 'vitest';
import { verifyMemoryContract } from '../memory-contract-verifier.js';
import { emptyProject, profileRow, projection, state } from './memory-contract-verifier-support.js';

const STYLE = 'engineering.module-boundary';
const STATUS = 'communication.status-summary';
const EXTRA = 'engineering.library-preference';
const UNREGISTERED = 'communication.review-format';

const emptyBefore = state(projection({}), emptyProject);
const setContract = {
  kind: 'profile-create' as const,
  deterministic: true,
  expectedKeys: [STYLE, STATUS],
};

function afterWith(...rows: ReturnType<typeof profileRow>[]) {
  return state(projection({ profile: rows }), emptyProject);
}

describe('profile-create expected-key set contract', () => {
  it('passes when exactly the two expected dimensions are created', () => {
    const result = verifyMemoryContract({
      before: emptyBefore,
      after: afterWith(
        profileRow(STYLE, 'Prefer small functions and clear names.'),
        profileRow(STATUS, 'State verification results before delivery.'),
      ),
      contract: setContract,
    });
    expect(result.outcome).toBe('passed');
  });

  it('fails with the real missing key when one expected dimension is absent', () => {
    const result = verifyMemoryContract({
      before: emptyBefore,
      after: afterWith(profileRow(STYLE, 'Prefer small functions and clear names.')),
      contract: setContract,
    });
    expect(result.outcome).toBe('failed');
    expect(result.reasons.join('; ')).toContain(STATUS);
    expect(result.reasons.join('; ')).toContain('missing');
    expect(result.reasons.join('; ')).not.toContain('__profile-key-mismatch__');
  });

  it('fails with the real unexpected key when an extra dimension is written', () => {
    const result = verifyMemoryContract({
      before: emptyBefore,
      after: afterWith(
        profileRow(STYLE, 'Prefer small functions and clear names.'),
        profileRow(STATUS, 'State verification results before delivery.'),
        profileRow(EXTRA, 'Prefer mature open-source libraries.'),
      ),
      contract: setContract,
    });
    expect(result.outcome).toBe('failed');
    expect(result.reasons.join('; ')).toContain(EXTRA);
    expect(result.reasons.join('; ')).toContain('unexpected');
  });

  it('fails with both the missing and the unexpected key for a wrong dimension', () => {
    const result = verifyMemoryContract({
      before: emptyBefore,
      after: afterWith(
        profileRow(STYLE, 'Prefer small functions and clear names.'),
        profileRow(EXTRA, 'Prefer mature open-source libraries.'),
      ),
      contract: setContract,
    });
    expect(result.outcome).toBe('failed');
    const reasons = result.reasons.join('; ');
    expect(reasons).toContain(STATUS);
    expect(reasons).toContain(EXTRA);
  });

  it('fails a no-op: every expected key is reported missing', () => {
    const result = verifyMemoryContract({
      before: emptyBefore,
      after: emptyBefore,
      contract: setContract,
    });
    expect(result.outcome).toBe('failed');
    const reasons = result.reasons.join('; ');
    expect(reasons).toContain(STYLE);
    expect(reasons).toContain(STATUS);
  });

  it('rejects an unregistered expected dimension', () => {
    const result = verifyMemoryContract({
      before: emptyBefore,
      after: afterWith(
        profileRow(STYLE, 'Prefer small functions and clear names.'),
        profileRow(UNREGISTERED, 'Retired key'),
      ),
      contract: { ...setContract, expectedKeys: [STYLE, UNREGISTERED] },
    });
    expect(result.outcome).toBe('failed');
    expect(result.reasons.join('; ')).toContain('not a registered stable dimension');
  });

  it('requires every expected key to be newly created, not pre-existing', () => {
    const before = state(
      projection({ profile: [profileRow(STATUS, 'Old status habit.')] }),
      emptyProject,
    );
    const result = verifyMemoryContract({
      before,
      after: afterWith(
        profileRow(STATUS, 'Old status habit.'),
        profileRow(STYLE, 'Prefer small functions and clear names.'),
      ),
      contract: setContract,
    });
    expect(result.outcome).toBe('failed');
    expect(result.reasons.join('; ')).toContain(STATUS);
  });

  it('requires an explicit/high fresh versioned entry for every expected key', () => {
    const stale = { ...profileRow(STYLE, 'Prefer small functions and clear names.'), revision: 2 };
    const observed = {
      ...profileRow(STATUS, 'State verification results before delivery.'),
      evidence: 'observed',
    };
    const result = verifyMemoryContract({
      before: emptyBefore,
      after: afterWith(stale, observed),
      contract: setContract,
    });
    expect(result.outcome).toBe('failed');
  });

  it('fails closed on an empty expected set instead of a vacuous pass', () => {
    const result = verifyMemoryContract({
      before: emptyBefore,
      after: emptyBefore,
      contract: { ...setContract, expectedKeys: [] },
    });
    expect(result.outcome).not.toBe('passed');
  });

  it('keeps the semantic gate for non-deterministic expected-set contracts', () => {
    const after = afterWith(
      profileRow(STYLE, 'Prefer small functions and clear names.'),
      profileRow(STATUS, 'State verification results before delivery.'),
    );
    const freeForm = { ...setContract, deterministic: false };
    expect(verifyMemoryContract({ before: emptyBefore, after, contract: freeForm }).outcome).toBe(
      'inconclusive',
    );
    expect(
      verifyMemoryContract({
        before: emptyBefore,
        after,
        contract: freeForm,
        semanticReview: { status: 'passed' },
      }).outcome,
    ).toBe('passed');
  });

  it('preserves single-key profile-create compatibility', () => {
    const single = { kind: 'profile-create' as const, deterministic: true, key: STYLE };
    expect(
      verifyMemoryContract({
        before: emptyBefore,
        after: afterWith(profileRow(STYLE, 'Prefer small functions and clear names.')),
        contract: single,
      }).outcome,
    ).toBe('passed');
    expect(
      verifyMemoryContract({
        before: emptyBefore,
        after: afterWith(profileRow(STATUS, 'State verification results before delivery.')),
        contract: single,
      }).outcome,
    ).toBe('failed');
  });
});
