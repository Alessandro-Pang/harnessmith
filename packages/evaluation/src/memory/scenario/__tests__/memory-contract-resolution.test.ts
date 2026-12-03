/**
 * Producer contract resolution: a declared expected-key set or single key is passed
 * through to the oracle unchanged (the oracle reports real missing/unexpected keys);
 * the resolver never synthesizes a sentinel key. Only legacy catalogs without any
 * declared key still observe the created key from the SQLite profile projection.
 */
import { describe, expect, it } from 'vitest';
import type { MemoryScenario } from '../../catalog/memory-catalog.js';
import {
  emptyProject,
  profileRow,
  projection,
  state,
} from '../../contract/__tests__/memory-contract-verifier-support.js';
import type { MemoryContract } from '../../contract/memory-contract-shared.js';
import { verifyMemoryContract } from '../../contract/memory-contract-verifier.js';
import { resolveMemoryContract } from '../verification-support.js';

const STYLE = 'engineering.module-boundary';
const STATUS = 'communication.status-summary';

function scenarioWith(
  stateContract?: MemoryContract,
  id = 'explicit-coding-style',
): MemoryScenario {
  return {
    id,
    scope: 'global-profile',
    expectedDecision: 'write',
    expectedAction: 'created',
    promptVariants: ['prompt one', 'prompt two'],
    setup: { globalMemory: 'empty', projectMemory: 'empty', taskCount: 1 },
    operation: 'reconcile-profile',
    ...(stateContract ? { stateContract } : {}),
  };
}

const emptyBefore = state(projection({}), emptyProject);
const twoKeysAfter = state(
  projection({
    profile: [
      profileRow(STATUS, 'State verification results before delivery.'),
      profileRow(STYLE, 'Prefer small functions and clear names.'),
    ],
  }),
  emptyProject,
);

describe('resolveMemoryContract expected-key handling', () => {
  it('passes a declared expected-key set through unchanged (no first-key pick, no sentinel)', () => {
    const contract: MemoryContract = {
      kind: 'profile-create',
      deterministic: true,
      expectedKeys: [STYLE, STATUS],
    };
    const resolved = resolveMemoryContract(scenarioWith(contract), emptyBefore, twoKeysAfter);
    expect(resolved).toEqual({ ...contract, operation: 'reconcile-profile' });
  });

  it('keeps the declared set even when only one key was written; the oracle reports the real missing key', () => {
    const contract: MemoryContract = {
      kind: 'profile-create',
      deterministic: true,
      expectedKeys: [STYLE, STATUS],
    };
    const onlyStyle = state(
      projection({ profile: [profileRow(STYLE, 'Prefer small functions and clear names.')] }),
      emptyProject,
    );
    const resolved = resolveMemoryContract(scenarioWith(contract), emptyBefore, onlyStyle);
    expect(resolved).toEqual({ ...contract, operation: 'reconcile-profile' });
    const result = verifyMemoryContract({
      before: emptyBefore,
      after: onlyStyle,
      ...(resolved ? { contract: resolved } : {}),
    });
    expect(result.outcome).toBe('failed');
    expect(result.reasons.join('; ')).toContain(STATUS);
    expect(result.reasons.join('; ')).not.toContain('__profile-key-mismatch__');
  });

  it('passes a declared single key through unchanged when the observed key differs', () => {
    const contract: MemoryContract = {
      kind: 'profile-create',
      deterministic: true,
      key: STYLE,
    };
    const resolved = resolveMemoryContract(scenarioWith(contract), emptyBefore, twoKeysAfter);
    expect(resolved).toEqual({ ...contract, operation: 'reconcile-profile' });
    const result = verifyMemoryContract({
      before: emptyBefore,
      after: twoKeysAfter,
      ...(resolved ? { contract: resolved } : {}),
    });
    expect(result.outcome).toBe('failed');
    expect(result.reasons.join('; ')).not.toContain('__profile-key-mismatch__');
  });

  it('still observes the created key for legacy catalogs without a declared key', () => {
    const resolved = resolveMemoryContract(
      scenarioWith(undefined, 'explicit-profile'),
      emptyBefore,
      twoKeysAfter,
    );
    expect(resolved?.kind).toBe('profile-create');
    expect(resolved?.key).toBe(STATUS);
    const explicit = resolveMemoryContract(
      scenarioWith({ kind: 'profile-create' }),
      emptyBefore,
      twoKeysAfter,
    );
    expect(explicit?.key).toBe(STATUS);
  });

  it('leaves non-profile-create contracts untouched', () => {
    const contract: MemoryContract = { kind: 'no-write' };
    expect(resolveMemoryContract(scenarioWith(contract), emptyBefore, twoKeysAfter)).toEqual({
      ...contract,
      operation: 'reconcile-profile',
    });
  });
});
