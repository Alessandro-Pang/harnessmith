import assert from 'node:assert/strict';
import { test } from 'vitest';
import { discoverMemoryCandidates } from '../memory-candidate-discovery.js';

/**
 * Memory policy discovery contracts (review fixes):
 * 1. Repeated observation stays an observed/medium candidate, never explicit/high.
 * 3. Conclusion-first expression order maps to communication.conclusion-first,
 *    not a freshly invented engineering.review-standard; a full review standard
 *    (conclusion + risks + evidence) still maps to engineering.review-standard.
 * 4. A durable project constraint is a project input candidate, not only the
 *    narrow repository-test case.
 */

test('repeated observation of a conclusion-first preference stays observed/medium', () => {
  for (const text of ['我连续几次都要求你先给结论。', 'I keep asking for the conclusion first.']) {
    const candidates = discoverMemoryCandidates({ source: 'chat', text });
    assert.equal(candidates.length, 1, text);
    const candidate = candidates[0];
    assert.equal(candidate?.kind, 'profile');
    assert.equal(candidate?.key, 'communication.conclusion-first');
    assert.equal(candidate?.evidence, 'observed');
    assert.equal(candidate?.confidence, 'medium');
    assert.equal(candidate?.reasonCode, 'repeated-observation');
    assert.equal(candidate?.namespace, 'global');
  }
});

test('repeated observation never downgrades an explicit cross-task default', () => {
  const candidates = discoverMemoryCandidates({
    source: 'chat',
    text: '以后评审先给结论',
  });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.evidence, 'explicit');
  assert.equal(candidates[0]?.confidence, 'high');
});

test('pure conclusion-first expression order maps to communication.conclusion-first', () => {
  const candidates = discoverMemoryCandidates({ source: 'chat', text: '以后评审先给结论' });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.kind, 'profile');
  assert.equal(candidates[0]?.key, 'communication.conclusion-first');
  assert.equal(candidates[0]?.evidence, 'explicit');
  assert.equal(candidates[0]?.confidence, 'high');
});

test('a full review standard (conclusion + risks + evidence) stays engineering.review-standard', () => {
  const candidates = discoverMemoryCandidates({
    source: 'chat',
    text: '以后代码评审默认先给结论，再列风险和证据。',
  });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.key, 'engineering.review-standard');
});

test('a durable non-test project constraint is discovered as a project input', () => {
  const candidates = discoverMemoryCandidates({
    source: 'chat',
    text: '这个仓库以后所有提交都必须经过 CI 检查。',
  });
  assert.equal(candidates.length, 1);
  const candidate = candidates[0];
  assert.equal(candidate?.kind, 'input');
  assert.equal(candidate?.purpose, 'constraint');
  assert.equal(candidate?.retention, 'durable');
  assert.equal(candidate?.namespace, 'project');
  assert.equal(candidate?.reasonCode, 'project-long-term-constraint');
});

test('the repository test constraint remains a project input, never a profile', () => {
  const candidates = discoverMemoryCandidates({
    source: 'chat',
    text: '这个仓库以后所有变更都先跑定向测试',
  });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.kind, 'input');
  assert.equal(candidates[0]?.namespace, 'project');
});
