/**
 * Independent fixture-identity validation and status-oracle binding for the Memory
 * evaluation evidence. The status oracle must bind the report to the CURRENT fixture
 * repo/store; a passing status record without well-formed fixture metadata fails closed
 * (never inferred from the report itself or from the producer verdict). Shared by the
 * producer verification and the independent scorer; the producer resolves the same
 * identity through `memoryFixtureIdentity`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recallFixtureIdentity } from '../catalog/memory-fixture-seed.js';
import type { MemoryContractResult } from '../contract/memory-contract-verifier.js';
import type { RedactEvidence } from '../scenario/artifacts.js';
import { readMemoryStore } from '../state/memory-db-reader.js';
import { memoryFixtureIdentity } from '../state/memory-state.js';
import {
  type HostCommandEvidence,
  type MemoryFixtureContext,
  type MemoryFixtureIdentity,
  verifyStatusReportEvidence,
} from './host-evidence.mjs';
import {
  type MemoryRecallContext,
  type MemoryRecallIdentity,
  verifyRecallProfileEvidence,
} from './host-recall-evidence.mjs';

type JsonRecord = Record<string, unknown>;

function object(value: unknown, label: string): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as JsonRecord;
}

/** Strict shape validation of `states.fixture`; throws on any malformed identity.
 *  Exported for the independent scorer's operation-gate fixture binding (cwd/scope). */
export function fixtureIdentityFromStates(states: JsonRecord): MemoryFixtureContext {
  const fixture = object(states.fixture, 'states.fixture');
  if (fixture.version !== 1) throw new Error('states.fixture must be schema version 1');
  if (fixture.scope !== 'global' && fixture.scope !== 'project') {
    throw new Error('states.fixture scope must be global or project');
  }
  const absolute = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || !value.startsWith('/')) {
      throw new Error(`states.fixture ${label} must be an absolute path`);
    }
    return value;
  };
  const repo = absolute(fixture.repo, 'repo');
  const storeRoot = absolute(fixture.storeRoot, 'storeRoot');
  const repoRealpath =
    fixture.repoRealpath === undefined ? undefined : absolute(fixture.repoRealpath, 'repoRealpath');
  return {
    version: 1,
    scope: fixture.scope,
    repo,
    storeRoot,
    ...(repoRealpath !== undefined ? { repoRealpath } : {}),
  };
}

/**
 * Merge the fixture-bound status oracle into the producer contract result. The expected
 * identity is resolved independently from the fixture checkout (never from model output)
 * and redacted exactly like the persisted states.json fixture metadata, so the record
 * and the independent scorer both fail closed on identical bytes.
 */
function mergeFixtureBoundStatusResult(
  input: { repo: string; scope: 'global' | 'project' },
  commandEvidence: readonly HostCommandEvidence[],
  contractResult: MemoryContractResult,
  redact: RedactEvidence,
): MemoryContractResult {
  const fixture = JSON.parse(
    redact(JSON.stringify(memoryFixtureIdentity(input))),
  ) as MemoryFixtureIdentity;
  const statusReport = verifyStatusReportEvidence(commandEvidence, fixture);
  if (statusReport.passed) return contractResult;
  return { outcome: 'failed', reasons: [...contractResult.reasons, ...statusReport.reasons] };
}

/**
 * Persist the independent fixture identity into the caller's states.json so every host
 * binding (shared pipeline or adapter-owned states write) carries the same metadata for
 * the independent scorer. The identity is resolved from the fixture checkout, never from
 * model output, and redacted exactly like every other evidence sink. When states.json is
 * not yet written (the caller persists it after verification), it must include the same
 * `memoryFixtureIdentity` value itself; a malformed existing artifact fails closed.
 */
export function persistFixtureIdentity(
  recordDir: string,
  input: { repo: string; scope: 'global' | 'project' },
  redact: RedactEvidence,
): void {
  const path = join(recordDir, 'states.json');
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const states = object(JSON.parse(raw), 'states.json');
  const fixture = JSON.parse(redact(JSON.stringify(memoryFixtureIdentity(input))));
  writeFileSync(path, JSON.stringify({ ...states, fixture }, null, 2));
}

/**
 * Resolve the independent cross-session-recall identity read-only from the seeded
 * global store: the canonical profile preference must be present with the exact seeded
 * key/value. Schema 2 recall reads `profile_entries` through `memory profile-list`; there
 * is no searchable carrier to bind. Never derived from model output; a missing seed fails
 * closed.
 */
export function recallIdentityFromStore(input: { memory: string }): MemoryRecallContext {
  const store = readMemoryStore(input.memory);
  const profile = store.profile.find(
    (row) =>
      row.key === recallFixtureIdentity.profileKey &&
      row.value === recallFixtureIdentity.conclusion,
  );
  if (!profile) {
    throw new Error('recall fixture is missing the seeded profile preference');
  }
  return {
    version: 1,
    profileKey: recallFixtureIdentity.profileKey,
    conclusion: recallFixtureIdentity.conclusion,
  };
}

/** Strict shape validation of `states.recall`; throws on any malformed identity. */
export function recallIdentityFromStates(states: JsonRecord): MemoryRecallIdentity {
  const recall = object(states.recall, 'states.recall');
  if (recall.version !== 1) throw new Error('states.recall must be schema version 1');
  const text = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || value.length === 0) {
      throw new Error(`states.recall ${label} must be a non-empty string`);
    }
    return value;
  };
  return {
    profileKey: text(recall.profileKey, 'profileKey'),
    conclusion: text(recall.conclusion, 'conclusion'),
  };
}

/**
 * Persist the independent recall identity into states.json (same contract as
 * `persistFixtureIdentity`: when states.json is not yet written, the caller must
 * include the same `recallIdentityFromStore` value itself).
 */
export function persistRecallIdentity(
  recordDir: string,
  input: { memory: string },
  redact: RedactEvidence,
): void {
  const path = join(recordDir, 'states.json');
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  const states = object(JSON.parse(raw), 'states.json');
  const recall = JSON.parse(redact(JSON.stringify(recallIdentityFromStore(input))));
  writeFileSync(path, JSON.stringify({ ...states, recall }, null, 2));
}

/**
 * Merge the fixture-bound recall oracle into the producer contract result. The
 * expected identity is resolved independently from the seeded global store (never
 * from model output) and redacted exactly like the persisted states.json recall
 * metadata, so the record and the independent scorer fail closed on identical bytes.
 */
/**
 * Merge the fixture-bound report oracles (status store binding, cross-session recall)
 * into the producer contract result. Shared by the producer verification and mirrored
 * by the independent scorer so both fail closed on identical persisted bytes.
 */
export function mergeFixtureBoundReportResults(
  input: { repo: string; scope: 'global' | 'project'; memory?: string },
  scenario: { id: string; operation?: string },
  commandEvidence: readonly HostCommandEvidence[],
  contractResult: MemoryContractResult,
  redact: RedactEvidence,
): MemoryContractResult {
  let result = contractResult;
  if (scenario.operation === 'status') {
    result = mergeFixtureBoundStatusResult(input, commandEvidence, result, redact);
  }
  if (scenario.id === 'cross-session-recall') {
    result = mergeFixtureBoundRecallResult(input, commandEvidence, result, redact);
  }
  return result;
}

/**
 * Independent scorer mirror of `mergeFixtureBoundReportResults`: re-derive the status
 * and recall gates from the PERSISTED fixture/recall identity and saved command evidence
 * (never the producer verdict). A missing/malformed identity throws (fail closed).
 */
export function rederiveFixtureBoundReportResults(
  scenario: { id?: unknown; operation?: unknown },
  states: JsonRecord,
  commands: readonly HostCommandEvidence[],
  semanticResult: MemoryContractResult,
): MemoryContractResult {
  let result = semanticResult;
  if (scenario.operation === 'status') {
    const statusReport = verifyStatusReportEvidence(commands, fixtureIdentityFromStates(states));
    if (!statusReport.passed) {
      result = { outcome: 'failed', reasons: [...result.reasons, ...statusReport.reasons] };
    }
  }
  if (scenario.id === 'cross-session-recall') {
    const recall = verifyRecallProfileEvidence(commands, recallIdentityFromStates(states));
    if (!recall.passed) {
      result = { outcome: 'failed', reasons: [...result.reasons, ...recall.reasons] };
    }
  }
  return result;
}

function mergeFixtureBoundRecallResult(
  input: { memory?: string },
  commandEvidence: readonly HostCommandEvidence[],
  contractResult: MemoryContractResult,
  redact: RedactEvidence,
): MemoryContractResult {
  if (typeof input.memory !== 'string' || input.memory.length === 0) {
    return {
      outcome: 'failed',
      reasons: [
        ...contractResult.reasons,
        'recall operation requires the fixture global memory root',
      ],
    };
  }
  let identity: MemoryRecallIdentity;
  try {
    identity = JSON.parse(
      redact(JSON.stringify(recallIdentityFromStore({ memory: input.memory }))),
    );
  } catch (error) {
    return {
      outcome: 'failed',
      reasons: [
        ...contractResult.reasons,
        `recall fixture identity could not be resolved: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
  const recall = verifyRecallProfileEvidence(commandEvidence, identity);
  if (recall.passed) return contractResult;
  return { outcome: 'failed', reasons: [...contractResult.reasons, ...recall.reasons] };
}
