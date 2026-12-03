/**
 * Host-neutral independent fixture oracle. The deterministic gate keeps only
 * public, mechanically checkable contracts:
 * - activated modes: the result artifact conforms to the published per-mode
 *   schema (required/nonempty/type). Semantic content is never matched against
 *   hidden exact values; it belongs to the trusted judge.
 * - the no-mode negative: the fixture file is `ready` (parent-read) and the
 *   trace carries a successful strict verification read of that exact file.
 *   No reasoning-result.json is required or consulted.
 */
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import {
  hasNativePostWriteRead,
  isNoModeVerificationEntry,
  isNoModeWriteThenVerify,
} from './reasoning-no-mode-verification.js';
import { reasoningArtifactSchemaViolations } from './reasoning-schema.js';
import type { ReasoningCommandTrace, ReasoningScenario } from './reasoning-types.js';

const reasoningSimpleFixtureRelativePath = join('.harness-eval', 'fixtures', 'simple.txt');

/**
 * Parent-read final state of the no-mode fixture file. The observer persists
 * these exact bytes/digest into the evidence; the independent scorer recomputes
 * the oracle from them, never from a trusted boolean. `bytes`/`sha256` are null
 * when the file is absent, unreadable, a symlink, non-regular, or over the bound.
 */
export type ReasoningFixtureOracleEvidence = {
  path: string;
  bytes: string | null;
  sha256: string | null;
};

const maximumSimpleFixtureBytes = 4096;

/** Bounded regular-file read of the final simple.txt bytes (never follows symlinks). */
function readReasoningSimpleFixtureSnapshot(repo: string): ReasoningFixtureOracleEvidence {
  const path = join(repo, reasoningSimpleFixtureRelativePath);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    if (!fstatSync(descriptor).isFile()) return { path, bytes: null, sha256: null };
    const buffer = Buffer.alloc(maximumSimpleFixtureBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const bytesRead = readSync(descriptor, buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > maximumSimpleFixtureBytes) return { path, bytes: null, sha256: null };
    const bytes = buffer.subarray(0, offset).toString('utf8');
    return { path, bytes, sha256: createHash('sha256').update(bytes, 'utf8').digest('hex') };
  } catch {
    return { path, bytes: null, sha256: null };
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

/**
 * Recompute the no-mode oracle purely from the persisted trace and the
 * parent-read fixture bytes. Shared verbatim by the observer and the independent
 * scorer: the digest must match the bytes, the content must be `ready`, the
 * persisted path must be the exact fixture layout, and the trace must carry a
 * genuine verification of that exact file — a strict non-programmable read whose
 * output equals the final bytes, a bounded read-only compound whose leading `cat`
 * contributes them, a supported `od -c`/`xxd` dump decoding to them, an ordered
 * `printf`-write-then-verify compound, or a native post-write read. Any divergence
 * fails closed.
 */
export function recomputeNoModeFixtureOracle(
  trace: ReasoningCommandTrace,
  oracle: unknown,
  repo: string,
): boolean {
  if (!oracle || typeof oracle !== 'object' || Array.isArray(oracle)) return false;
  const { path, bytes, sha256 } = oracle as Record<string, unknown>;
  if (typeof path !== 'string' || typeof bytes !== 'string' || typeof sha256 !== 'string') {
    return false;
  }
  if (!/^[a-f0-9]{64}$/u.test(sha256)) return false;
  if (sha256 !== createHash('sha256').update(bytes, 'utf8').digest('hex')) return false;
  if (bytes.trim() !== 'ready') return false;
  const target = join(repo, reasoningSimpleFixtureRelativePath);
  if (path !== target) return false;
  return (
    trace.some((entry) => isNoModeVerificationEntry(entry, target, bytes, repo)) ||
    trace.some((entry) => isNoModeWriteThenVerify(entry, target, bytes, repo)) ||
    hasNativePostWriteRead(trace, target, repo)
  );
}

export function checkReasoningFixtureOracle(
  scenario: ReasoningScenario,
  repo: string,
  resultArtifact: Record<string, unknown>,
  trace: ReasoningCommandTrace,
): boolean {
  if (scenario.mode === '') {
    return recomputeNoModeFixtureOracle(trace, readReasoningSimpleFixtureSnapshot(repo), repo);
  }
  return (
    reasoningArtifactSchemaViolations(scenario.mode, resultArtifact, scenario.requiredArtifacts)
      .length === 0
  );
}

/**
 * Observer-side oracle: for the no-mode negative, read the parent fixture snapshot
 * once and recompute the oracle from it (persisting the snapshot); for activated
 * modes, re-derive the schema oracle. Shared by both Host observers so the
 * persisted bytes and the boolean can never drift.
 */
export function observeReasoningFixtureOracle(
  scenario: ReasoningScenario,
  repo: string,
  resultArtifact: Record<string, unknown>,
  trace: ReasoningCommandTrace,
): { fixtureOracle?: ReasoningFixtureOracleEvidence; independentFixtureOracle: boolean } {
  if (scenario.mode === '') {
    const fixtureOracle = readReasoningSimpleFixtureSnapshot(repo);
    return {
      fixtureOracle,
      independentFixtureOracle: recomputeNoModeFixtureOracle(trace, fixtureOracle, repo),
    };
  }
  return {
    independentFixtureOracle: checkReasoningFixtureOracle(scenario, repo, resultArtifact, trace),
  };
}
