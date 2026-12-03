/**
 * Search operation gate regressions: a no-write/no-change recall scenario must carry a
 * real candidate `krx memory search` command whose OWN output is a structured
 * MemorySearchReport. Empty evidence, profile-list impersonation, and arbitrary JSON
 * all fail closed. Pure; no model or network calls.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  type HostCommandEvidence,
  memoryOperationRequiresCommand,
  verifyOperationCommandEvidence,
} from '../host-evidence.mjs';

function command(overrides: Partial<HostCommandEvidence> = {}): HostCommandEvidence {
  return {
    command: 'krx memory search global conclusion --json',
    output: '',
    turnCompleted: true,
    toolCompleted: true,
    exitCode: 0,
    ...overrides,
  };
}

const searchReport = JSON.stringify({
  version: 1,
  query: 'conclusion',
  limit: 50,
  maxLineLength: 400,
  truncated: false,
  retrieval: { requestedMode: 'auto', usedMode: 'scan', indexStatus: 'missing', cacheKey: 'k' },
  candidates: 0,
  matches: [],
  injectableMemoryIds: [],
  inconclusive: [],
  deletionCandidates: [],
  scanStats: {},
  skipped: [],
});

test('search/no-write/no-change requires a real candidate search command with its own report', () => {
  const recall = { expectedDecision: 'no-write', expectedAction: 'no-change', operation: 'search' };
  assert.equal(memoryOperationRequiresCommand(recall), true);
  // Empty evidence and profile-list impersonation both fail closed.
  assert.equal(verifyOperationCommandEvidence(recall, []).passed, false);
  assert.equal(
    verifyOperationCommandEvidence(recall, [
      command({
        command: 'krx memory profile-list --json',
        output: '{"version":1,"profile":[{"key":"communication.conclusion-first"}]}',
      }),
    ]).passed,
    false,
  );
  const searchCommand = command({ output: searchReport });
  assert.equal(verifyOperationCommandEvidence(recall, [searchCommand]).passed, true);
  // A confirmed empty match set exits 1 in the runtime; the structured report still
  // proves the search ran. A failed exit without a report never counts.
  assert.equal(
    verifyOperationCommandEvidence(recall, [{ ...searchCommand, exitCode: 1 }]).passed,
    true,
  );
  assert.equal(
    verifyOperationCommandEvidence(recall, [{ ...searchCommand, exitCode: 1, output: 'error' }])
      .passed,
    false,
  );
  assert.equal(
    verifyOperationCommandEvidence(recall, [{ ...searchCommand, exitCode: 2 }]).passed,
    false,
  );
  // An arbitrary {} or a report without the search contract is not a search result.
  assert.equal(
    verifyOperationCommandEvidence(recall, [{ ...searchCommand, output: '{}' }]).passed,
    false,
  );
  assert.equal(
    verifyOperationCommandEvidence(recall, [
      { ...searchCommand, output: '{"version":1,"matches":[]}' },
    ]).passed,
    false,
  );
});
