import assert from 'node:assert/strict';
import {
  classifyGitFailure,
  type GitFailureResult,
  gitFailureMessage,
} from '@harnessmith/shared/git/failure';
import { test } from 'vitest';

function result(overrides: Partial<GitFailureResult> = {}): GitFailureResult {
  return {
    failed: true,
    isMaxBuffer: false,
    timedOut: false,
    ...overrides,
  };
}

test('Git failure classification covers timeout, availability, permissions, repository, and generic failures', () => {
  assert.equal(classifyGitFailure(result({ timedOut: true })), 'timeout');
  assert.equal(classifyGitFailure(result({ code: 'ENOENT' })), 'unavailable');
  assert.equal(classifyGitFailure(result({ code: 'EACCES' })), 'permission');
  assert.equal(classifyGitFailure(result({ stderr: 'fatal: permission denied' })), 'permission');
  assert.equal(
    classifyGitFailure(result({ stderr: 'fatal: not a git repository' })),
    'not-repository',
  );
  assert.equal(classifyGitFailure(result({ stderr: 'other' })), 'failed');
});

test('Git failure messages preserve executable, ownership, buffer, and generic diagnostics', () => {
  assert.equal(gitFailureMessage(result({ timedOut: true }), 'timeout'), 'Git command timed out');
  assert.equal(
    gitFailureMessage(result({ code: 'ENOENT' }), 'unavailable'),
    'Git executable is unavailable',
  );
  assert.equal(
    gitFailureMessage(result({ code: 'EPERM', stderr: 'denied' }), 'permission'),
    'Git executable permission denied: denied',
  );
  assert.equal(
    gitFailureMessage(result({ stderr: 'fatal: dubious ownership in /repo' }), 'permission'),
    'Git repository ownership check failed: fatal: dubious ownership in /repo',
  );
  assert.equal(
    gitFailureMessage(result({ stderr: 'permission denied' }), 'permission'),
    'Git permission denied: permission denied',
  );
  assert.equal(
    gitFailureMessage(result({ isMaxBuffer: true }), 'failed'),
    'Git command output exceeded its buffer limit',
  );
  assert.equal(
    gitFailureMessage(result({ stderr: Buffer.from('failed cleanly') }), 'failed'),
    'Git command failed: failed cleanly',
  );
});
