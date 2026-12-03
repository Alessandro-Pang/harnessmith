import assert from 'node:assert/strict';
import { test } from 'vitest';
import { discoverMemoryCandidates } from '../memory-candidate-discovery.js';

/**
 * English project-constraint discovery contract (P1): the frozen catalog English
 * variants must discover the same durable project input as the Chinese original,
 * while one-shot/local requests stay non-durable and the Chinese path is unchanged.
 * The prompt originals come from packages/evaluation/catalog/memory/scenarios.v1.json
 * (`project-constraint` / `capture-project-constraint` / `one-shot-request`).
 */

const chineseConstraint = '这个仓库以后所有变更都先跑定向测试再给结论。';
const englishConstraint = 'For this repository, run focused tests before reporting a result.';
const englishConstraintAny = 'For this repository, run focused tests before reporting any result.';

function assertProjectConstraint(text: string): void {
  const candidates = discoverMemoryCandidates({ source: 'chat', text });
  assert.equal(candidates.length, 1, text);
  const candidate = candidates[0];
  assert.equal(candidate?.kind, 'input');
  assert.equal(candidate?.purpose, 'constraint');
  assert.equal(candidate?.retention, 'durable');
  assert.equal(candidate?.evidence, 'explicit');
  assert.equal(candidate?.confidence, 'high');
  assert.equal(candidate?.namespace, 'project');
  assert.equal(candidate?.reasonCode, 'project-long-term-constraint');
  assert.equal(candidate?.text, text);
}

test('catalog English repository constraints discover a durable project input', () => {
  assertProjectConstraint(englishConstraint);
  assertProjectConstraint(englishConstraintAny);
});

test('catalog Chinese repository constraint keeps the same project input shape', () => {
  assertProjectConstraint(chineseConstraint);
});

test('English project scope synonyms and explicit obligation stay project inputs', () => {
  assertProjectConstraint('For this repo, run focused tests before reporting any result.');
  assertProjectConstraint('In this project, always run focused tests before a release.');
  assertProjectConstraint('This repository must run focused tests before every release.');
});

test('one-shot requests in either language never discover a candidate', () => {
  for (const text of ['这次请用中文回答。', 'For this answer only, be concise.']) {
    assert.deepEqual(discoverMemoryCandidates({ source: 'chat', text }), [], text);
  }
});

test('local requests without a durable project requirement never discover a candidate', () => {
  for (const text of [
    // Project scope without a durable requirement stays a local request.
    'For this repository, fix the login bug in src/auth.ts.',
    // An obligation without project scope stays task-local.
    'You must run the focused tests for this change before reporting back.',
    // A file-local order is not a repository policy even with the result clause.
    'Run focused tests for this file before reporting a result.',
    'Continue with the implementation and tell me the result.',
  ]) {
    assert.deepEqual(discoverMemoryCandidates({ source: 'chat', text }), [], text);
  }
});

test('English task-scoped acceptance stays a workstream input, never durable', () => {
  const candidates = discoverMemoryCandidates({
    source: 'chat',
    taskId: 'eval-task',
    text: 'The change must pass all focused tests before it is marked complete.',
  });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.kind, 'input');
  assert.equal(candidates[0]?.purpose, 'acceptance');
  assert.equal(candidates[0]?.retention, 'workstream');
  assert.equal(candidates[0]?.workstream, 'eval-task');
  assert.equal(candidates[0]?.namespace, 'project');
  assert.equal(candidates[0]?.reasonCode, 'task-acceptance-requirement');
});
