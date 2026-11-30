import assert from 'node:assert/strict';
import { test } from 'vitest';
import { isRegisteredDimension } from '../../profile/dimension-registry.js';
import { discoverMemoryCandidates } from '../memory-candidate-discovery.js';

function profileKeys(text: string): string[] {
  return discoverMemoryCandidates({ source: 'chat', text })
    .filter((candidate) => candidate.kind === 'profile')
    .map((candidate) => candidate.key ?? '');
}

test('project-scoped HTTP and language preferences never become global profile', () => {
  for (const text of [
    '这个仓库以后 HTTP 请求优先使用 got',
    '本仓库以后都用中文回答',
    '这个项目以后默认用中文评审',
  ]) {
    const candidates = discoverMemoryCandidates({ source: 'chat', text });
    assert.ok(
      candidates.every((candidate) => candidate.kind !== 'profile'),
      `project scope must gate global profile: ${text}`,
    );
    assert.ok(
      candidates.every((candidate) => candidate.namespace !== 'global'),
      `project scope must stay project-contained: ${text}`,
    );
  }
  // Project-scoped durable preferences stay project inputs.
  const http = discoverMemoryCandidates({
    source: 'chat',
    text: '这个仓库以后 HTTP 请求优先使用 got',
  });
  assert.equal(http[0]?.kind, 'input');
  assert.equal(http[0]?.namespace, 'project');
  const language = discoverMemoryCandidates({ source: 'chat', text: '本仓库以后都用中文回答' });
  assert.equal(language[0]?.kind, 'input');
  assert.equal(language[0]?.namespace, 'project');
});

test('current/this/that scope forms keep preferences project-contained', () => {
  const scopedTexts = [
    '当前仓库以后 HTTP 请求优先使用 got',
    '当前项目以后都用中文回答',
    '此仓库以后所有变更都先跑定向测试',
    '此项目以后默认用中文评审',
    '该仓库以后 HTTP 请求优先使用 got',
    '本代码库以后所有变更都先跑定向测试',
    '当前 repo 以后 HTTP 请求优先使用 got',
    'this repository 以后 HTTP 请求优先使用 got',
  ];
  for (const text of scopedTexts) {
    const candidates = discoverMemoryCandidates({ source: 'chat', text });
    assert.ok(candidates.length > 0, `scope form must yield a project candidate: ${text}`);
    assert.ok(
      candidates.every((candidate) => candidate.kind !== 'profile'),
      `project scope must gate global profile: ${text}`,
    );
    assert.ok(
      candidates.every((candidate) => candidate.namespace === 'project'),
      `project scope must stay project-contained: ${text}`,
    );
    assert.equal(candidates[0]?.kind, 'input', text);
  }
});

test('truly global preferences are not mistaken for project scope', () => {
  assert.deepEqual(profileKeys('以后所有项目 HTTP 请求优先使用 got'), [
    'engineering.library-preference',
  ]);
  assert.deepEqual(profileKeys('以后都用中文回答'), ['communication.language']);
});

test('frozen global examples keep their exact dimensions', () => {
  assert.deepEqual(profileKeys('以后 HTTP 请求优先使用 got'), ['engineering.library-preference']);
  assert.deepEqual(profileKeys('以后都用中文回答'), ['communication.language']);
  assert.deepEqual(profileKeys('以后代码评审默认先给结论，再列风险和证据。'), [
    'engineering.review-standard',
  ]);
  assert.deepEqual(
    profileKeys('以后所有 review 都必须先基于当前 diff，逐项给出位置、影响、证据和最小修复方向。'),
    ['engineering.review-standard'],
  );
});

test('the promised stable dimension families are discoverable', () => {
  const cases: Array<[string, string]> = [
    ['以后所有变更都先跑定向测试再给结论。', 'engineering.testing-habit'],
    ['以后回答都结论先行，再给细节。', 'communication.conclusion-first'],
    ['以后对比方案默认用表格，尽量简洁。', 'communication.detail-level'],
    ['以后汇报结果先给一句话摘要。', 'communication.status-summary'],
    ['以后单文件超过 300 行就按职责拆分，保持模块解耦。', 'engineering.module-boundary'],
    ['我长期研究 Agent Memory 的可靠性分级。', 'interests.current-research'],
    ['以后默认异步协作，先给方案再动手。', 'personal.work-style'],
    ['以后工作时间默认不安排跨时区会议。', 'personal.current-constraint'],
    ['我目前是这个开源项目的维护者。', 'identity.current-role'],
  ];
  for (const [text, key] of cases) {
    assert.deepEqual(profileKeys(text), [key], text);
  }
});

test('role requests without a first-person assertion never become identity profile', () => {
  for (const text of [
    '我的PR需要维护者审阅',
    '我的项目正在寻找负责人',
    '项目寻找负责人',
    '这个 PR 需要一位 maintainer',
    'my PR needs a maintainer',
  ]) {
    assert.deepEqual(profileKeys(text), [], text);
    const candidates = discoverMemoryCandidates({ source: 'chat', text });
    assert.ok(
      candidates.every(
        (candidate) =>
          !(
            candidate.kind === 'profile' &&
            candidate.evidence === 'explicit' &&
            candidate.confidence === 'high'
          ),
      ),
      `ordinary requests must not yield explicit/high profile: ${text}`,
    );
  }
});

test('explicit first-person role assertions keep identity.current-role', () => {
  for (const text of [
    '我是后端工程师',
    '我担任这个开源项目的维护者',
    '我的角色是评审负责人',
    '我目前是这个开源项目的维护者。',
    'I am the maintainer of this library',
    "I'm the lead engineer",
  ]) {
    assert.deepEqual(profileKeys(text), ['identity.current-role'], text);
  }
});

test('one-shot and task-scoped phrasing never produce durable profile candidates', () => {
  for (const text of [
    '这次请用中文回答',
    '这次先给结论',
    '本次评审先检查当前 diff',
    '帮我查一下这个报错',
    '这次默认用表格',
  ]) {
    assert.deepEqual(profileKeys(text), [], text);
  }
});

test('every emitted profile key is a registered stable dimension', () => {
  const texts = [
    '以后 HTTP 请求优先使用 got',
    '以后都用中文回答',
    '以后所有变更都先跑定向测试再给结论。',
    '以后回答都结论先行，再给细节。',
    '我长期研究 Agent Memory 的可靠性分级。',
    '我目前是这个开源项目的维护者。',
  ];
  for (const text of texts) {
    for (const key of profileKeys(text)) {
      assert.equal(isRegisteredDimension(key), true, `${text} -> ${key}`);
    }
  }
});

test('structured facts stay project proposals and cannot self-report a profile key', () => {
  const candidates = discoverMemoryCandidates({
    source: 'tool',
    text: '以后都用中文回答',
    structured: {
      kind: 'finding',
      conclusion: 'A finding cannot become a profile dimension.',
      evidence: ['evidence'],
      sourceRefs: ['test:registry-gate'],
    },
  });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0]?.kind, 'finding');
  assert.equal(candidates[0]?.namespace, 'project');
});
