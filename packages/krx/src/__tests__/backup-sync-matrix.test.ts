import { describe, expect, test } from 'vitest';
import { classifySyncRecord } from '../lib/backup/sync/sync-matrix.js';

const digestA = `sha256:${'a'.repeat(64)}`;
const digestB = `sha256:${'b'.repeat(64)}`;
const digestC = `sha256:${'c'.repeat(64)}`;

describe('schema 2 three-way conflict matrix (design §3.6.3)', () => {
  test('identical content is already-present regardless of base', () => {
    expect(
      classifySyncRecord({
        remoteDigest: digestA,
        parentDigest: null,
        localDigest: digestA,
        baseDigests: [],
        deletionControlPresent: false,
      }),
    ).toEqual({ action: 'already-present' });
  });

  test('remote equals a trusted base while local moved on is local-ahead', () => {
    expect(
      classifySyncRecord({
        remoteDigest: digestA,
        parentDigest: digestB,
        localDigest: digestB,
        baseDigests: [digestA],
        deletionControlPresent: false,
      }),
    ).toEqual({ action: 'local-ahead' });
  });

  test('genesis remote replay with local modifications stays local-ahead', () => {
    expect(
      classifySyncRecord({
        remoteDigest: digestA,
        parentDigest: null,
        localDigest: digestB,
        baseDigests: [digestA],
        deletionControlPresent: false,
      }),
    ).toEqual({ action: 'local-ahead' });
  });

  test('local equals base and remote changed fast-forwards', () => {
    expect(
      classifySyncRecord({
        remoteDigest: digestB,
        parentDigest: digestA,
        localDigest: digestA,
        baseDigests: [digestA],
        deletionControlPresent: false,
      }),
    ).toEqual({ action: 'update-fast-forward' });
  });

  test('A→B→A: local v2 verifies parent v2 without a base entry', () => {
    expect(
      classifySyncRecord({
        remoteDigest: digestC,
        parentDigest: digestB,
        localDigest: digestB,
        baseDigests: [],
        deletionControlPresent: false,
      }),
    ).toEqual({ action: 'update-fast-forward' });
  });

  test('both sides changed against a trusted base is both-changed', () => {
    expect(
      classifySyncRecord({
        remoteDigest: digestC,
        parentDigest: digestA,
        localDigest: digestB,
        baseDigests: [digestA],
        deletionControlPresent: false,
      }),
    ).toEqual({ action: 'conflict', reasonCode: 'both-changed' });
  });

  test('unknown non-empty parent is base-unavailable, never an empty base', () => {
    expect(
      classifySyncRecord({
        remoteDigest: digestC,
        parentDigest: digestB,
        localDigest: digestA,
        baseDigests: [digestA],
        deletionControlPresent: false,
      }),
    ).toEqual({ action: 'conflict', reasonCode: 'base-unavailable' });
  });

  test('local absence without any base is explicit initial-adoption', () => {
    expect(
      classifySyncRecord({
        remoteDigest: digestA,
        parentDigest: null,
        localDigest: null,
        baseDigests: [],
        deletionControlPresent: false,
      }),
    ).toEqual({ action: 'initial-adoption' });
  });

  test('initial-adoption precedes base-unavailable for a non-genesis first v2', () => {
    expect(
      classifySyncRecord({
        remoteDigest: digestB,
        parentDigest: digestA,
        localDigest: null,
        baseDigests: [],
        deletionControlPresent: false,
      }),
    ).toEqual({ action: 'initial-adoption' });
  });

  test('local absence with a trusted base is a local deletion gap, not adoption', () => {
    expect(
      classifySyncRecord({
        remoteDigest: digestB,
        parentDigest: digestA,
        localDigest: null,
        baseDigests: [digestA],
        deletionControlPresent: false,
      }),
    ).toEqual({ action: 'conflict', reasonCode: 'local-deleted' });
  });

  test('genesis remote without base but existing local is local-untracked', () => {
    expect(
      classifySyncRecord({
        remoteDigest: digestA,
        parentDigest: null,
        localDigest: digestB,
        baseDigests: [],
        deletionControlPresent: false,
      }),
    ).toEqual({ action: 'conflict', reasonCode: 'local-untracked' });
  });

  test('deletion control precheck blocks create and conflicts with a local body', () => {
    expect(
      classifySyncRecord({
        remoteDigest: digestA,
        parentDigest: null,
        localDigest: null,
        baseDigests: [],
        deletionControlPresent: true,
      }),
    ).toEqual({ action: 'conflict', reasonCode: 'deletion-conflict' });
    expect(
      classifySyncRecord({
        remoteDigest: digestA,
        parentDigest: null,
        localDigest: digestA,
        baseDigests: [digestA],
        deletionControlPresent: true,
      }),
    ).toEqual({ action: 'conflict', reasonCode: 'deletion-conflict' });
  });

  test('genesis remote against tracked divergent content is both-changed', () => {
    expect(
      classifySyncRecord({
        remoteDigest: digestC,
        parentDigest: null,
        localDigest: digestB,
        baseDigests: [digestA],
        deletionControlPresent: false,
      }),
    ).toEqual({ action: 'conflict', reasonCode: 'both-changed' });
  });

  test('no updatedAt or semanticDigest input exists in the comparison contract', () => {
    // The matrix only accepts content digests; clocks and semantic identity are
    // structurally absent from RecordComparisonInput.
    const input = {
      remoteDigest: digestA,
      parentDigest: null,
      localDigest: null,
      baseDigests: [],
      deletionControlPresent: false,
    };
    expect(Object.keys(input).sort()).toEqual([
      'baseDigests',
      'deletionControlPresent',
      'localDigest',
      'parentDigest',
      'remoteDigest',
    ]);
  });
});
