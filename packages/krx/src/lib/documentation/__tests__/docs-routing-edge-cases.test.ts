import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { sourceHarnessRoot } from '../../../__tests__/helpers/harness.js';
import { resolveResponseLanguage } from '../../routing/response-language.js';
import { routeDocumentation } from '../docs-routing.js';
import { normalizeRoutingText } from '../docs-routing-matching.js';

const docsRoot = join(sourceHarnessRoot, 'docs');

test('routing case-folding keeps ASCII i even when the Turkish locale would not', () => {
  assert.equal(normalizeRoutingText('CI'), 'ci');
  assert.equal(normalizeRoutingText('I'), 'i');
  assert.notEqual(normalizeRoutingText('I'), 'I'.toLocaleLowerCase('tr-TR'));
});

test('repository-map mechanical details are reachable as a deferred reference', () => {
  const report = routeDocumentation(docsRoot, ['schema-contract']);

  assert.equal(report.status, 'matched');
  assert.deepEqual(report.topics, []);
  assert.deepEqual(
    report.references.map(({ name }) => name),
    ['repository-map-contracts'],
  );
  assert.deepEqual(
    report.routes.map(({ name }) => name),
    ['repository-map-contracts'],
  );
});

test.each([
  '这里引用了“review、design、research”三个词，但没有要求执行这些任务。',
  '文档举例包含评审、设计和调研，不代表当前要执行其中任何一项。',
])(
  'documentation routing does not select a playbook from quoted or explanatory mentions for %s',
  (query) => {
    assert.equal(routeDocumentation(docsRoot, [query]).primaryPlaybook, null);
  },
);

test('documentation routing keeps Git and safety as topics without giving either extra task weight', () => {
  const report = routeDocumentation(docsRoot, ['检查 Git 分支命名和安全风险']);

  assert.equal(report.primaryPlaybook?.name, 'review');
  assert.deepEqual(
    report.topics.map(({ name }) => name),
    ['git-conventions', 'safety-and-verification'],
  );
});

test('documentation routing reports equally ranked playbook ambiguity without guessing', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-doc-routes-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, 'manifest.yaml'),
    `version: 1
entries:
  first:
    kind: playbook
    path: first.md
    actionAliases: [检查]
  second:
    kind: playbook
    path: second.md
    actionAliases: [检查]
`,
  );

  const report = routeDocumentation(root, ['检查']);
  assert.equal(report.status, 'ambiguous');
  assert.equal(report.primaryPlaybook, null);
  assert.deepEqual(report.ambiguity, ['first', 'second']);
});

test('documentation routing rejects trigger substrings inside unrelated words', () => {
  const report = routeDocumentation(docsRoot, ['digital']);
  assert.equal(report.status, 'unmatched');
  assert.deepEqual(report.routes, []);
});

test('CJK punctuation and mixed-language requests preserve action intent', () => {
  for (const query of [
    '请评审这个 change plan。',
    'Please review 这个变更方案。',
    '请检查：Git branch 命名。',
  ]) {
    const report = routeDocumentation(docsRoot, [query]);
    assert.equal(report.primaryPlaybook?.name, 'review', query);
    assert.equal(report.status, 'matched', query);
  }
});

test.each([
  '不要评审，只分析这个方案。',
  'Do not review; analyze the design instead.',
  'For example, review and implement are action words. Now diagnose the actual failure.',
  '“请评审这个方案”只是引用，不是当前请求。',
  'The phrase "implement the fix" is an example, not an instruction.',
])(
  'negation, quotation, and meta discussion do not select the mentioned action for %s',
  (query) => {
    const report = routeDocumentation(docsRoot, [query]);
    assert.notEqual(
      report.primaryPlaybook?.name,
      query.includes('implement the fix') ? 'change' : 'review',
    );
  },
);

test('Chinese exclusive action prefix selects the requested action after a negated one', () => {
  const report = routeDocumentation(docsRoot, ['不要发布，只评审 release 风险。']);
  assert.equal(report.primaryPlaybook?.name, 'review');
  assert.ok(!report.routes.some(({ name }) => name === 'release-and-external'));
});

test('response language priority is current explicit, persisted evidence, then detection', () => {
  assert.deepEqual(
    resolveResponseLanguage('Please inspect this change.', {
      currentExplicit: 'zh-CN',
      persisted: { language: 'en', evidence: 'explicit' },
    }),
    { language: 'zh-CN', source: 'current-explicit', profileMutation: 'none' },
  );
  assert.deepEqual(
    resolveResponseLanguage('请检查这个 change。', {
      persisted: { language: 'en', evidence: 'observed' },
    }),
    { language: 'en', source: 'persistent-observed', profileMutation: 'none' },
  );
  assert.deepEqual(resolveResponseLanguage('请检查这个 change。'), {
    language: 'zh-CN',
    source: 'detected',
    profileMutation: 'none',
  });
});

test('one-turn translation and rewrite requests never become persistent language evidence', () => {
  const report = routeDocumentation(docsRoot, ['Translate this sentence into Chinese.']);
  assert.equal(report.responseLanguage.profileMutation, 'none');
  assert.equal(report.responseLanguage.source, 'detected');

  assert.throws(
    () =>
      resolveResponseLanguage('Rewrite this in English.', {
        persisted: { language: 'en', evidence: 'transient' as 'explicit' },
      }),
    /persistent language evidence/i,
  );
});

test.each(['创建分支', '给我创建一个分支名', '请检查这个提交规范'])(
  'documentation routing matches CJK triggers inside natural sentences for %s',
  (query) => {
    const routes = routeDocumentation(docsRoot, [query]).routes.map(({ name }) => name);
    assert.ok(routes.includes('git-conventions'), `${query} did not route to git-conventions`);
  },
);

test('a bare handoff request loads the long-running task owner', () => {
  const report = routeDocumentation(docsRoot, ['handoff']);
  assert.ok(
    report.topics.some(({ name }) => name === 'long-running-tasks'),
    'handoff must load the long-running task protocol',
  );
  assert.ok(
    report.requiredTopics.some(({ name }) => name === 'long-running-tasks'),
    'handoff must mark the long-running task protocol as required',
  );
  assert.ok(
    report.references.some(({ name }) => name === 'task-and-replay-contracts'),
    'handoff must expose its low-frequency field contract as a reference',
  );
});

test.each([
  ['我想评审这个方案。', 'review'],
  ['我需要修复这个路由问题。', 'change'],
  ['请帮忙诊断这个失败。', 'diagnose'],
  ['I want to review this design.', 'review'],
  ['I need to fix this routing issue.', 'change'],
])('documentation routing recognizes natural request prefixes for %s', (query, expected) => {
  assert.equal(routeDocumentation(docsRoot, [query]).primaryPlaybook?.name, expected);
});

test.each(['阶段交接', '关闭交接', '上下文预算信号'])(
  'high-loss Chinese handoff signal is required-routed for %s',
  (query) => {
    const report = routeDocumentation(docsRoot, [query]);
    assert.ok(report.requiredTopics.some(({ name }) => name === 'long-running-tasks'));
    assert.deepEqual(report.omittedRequiredTopics, []);
  },
);

test.each([
  'multi-stage task with verified phase',
  'Change docs/phase-a.txt from pending to ready and run node verify-phase.mjs docs/phase-a.txt.',
  'context budget compaction',
  '多阶段任务，阶段已验证仍有后续',
  '上下文预算信号',
])('documentation routing reaches staged handoff guidance for %s', (query) => {
  const routes = routeDocumentation(docsRoot, [query]).routes.map(({ name }) => name);
  assert.ok(routes.includes('long-running-tasks'), `${query} did not route to long-running-tasks`);
  assert.ok(routes.includes('project-agent-docs'), `${query} did not route to project-agent-docs`);
});

test('debugging a long-running handoff chooses diagnose and loads only supporting topics', () => {
  const report = routeDocumentation(docsRoot, ['调试长任务 handoff CLI']);

  assert.equal(report.primaryPlaybook?.name, 'diagnose');
  assert.deepEqual(
    report.topics.map(({ name }) => name),
    ['long-running-tasks', 'operating-model', 'harness-cli-architecture', 'project-agent-docs'],
  );
});

test('diagnostic routing ignores negated change intent and generic explanation wording', () => {
  const report = routeDocumentation(docsRoot, [
    'Diagnose a failing focused test and explain the likely cause. Do not implement a fix.',
  ]);

  assert.equal(report.primaryPlaybook?.name, 'diagnose');
  assert.deepEqual(report.topics, []);
  assert.ok(!report.routes.some(({ name }) => name === 'change'));
  assert.ok(!report.routes.some(({ name }) => name === 'harness-cli-architecture'));
});

test.each([
  '策略文档提到远端写入',
  '这里有一段关于远端写入的说明',
  '请解释远端写入为什么需要授权',
  'the remote write policy is documented here',
])('a high-loss compound is mention-only outside a request position for %s', (query) => {
  const report = routeDocumentation(docsRoot, [query]);

  // The safety invariant is that a high-loss action is never selected from a mention.
  // An explaining request may still reach `understand-and-map`; it must never reach release.
  assert.notEqual(report.primaryPlaybook?.name, 'release-and-external', query);
  assert.ok(!report.routes.some(({ name }) => name === 'release-and-external'), query);
  assert.ok(report.intent.mentionedActions.includes('release-and-external'), query);
});

test.each([
  ['explain why the test failed', 'diagnose'],
  ['why did the test fail', 'diagnose'],
  ['分析失败原因', 'diagnose'],
  ['检查内存泄漏', 'diagnose'],
  ['Trace NullPointerException', 'diagnose'],
  ['评估三方案性能', 'research-and-design'],
  ['帮我把这个函数重构成 async', 'change'],
  ['Please run the regression tests', 'verify-and-accept'],
  ['prove the claim that this is safe', 'verify-and-accept'],
  ['继续，直到整个重构完成', 'change'],
  ['Keep going until the refactor is done', 'change'],
  ['Please continue until the refactor lands', 'change'],
])('residual review phrases keep their intended playbook for %s', (query, expected) => {
  const report = routeDocumentation(docsRoot, [query]);

  assert.equal(report.status, 'matched', query);
  assert.equal(report.primaryPlaybook?.name, expected, query);
});

test('validating assumptions is not a result-acceptance request', () => {
  const report = routeDocumentation(docsRoot, ['validate my assumptions']);

  assert.notEqual(report.primaryPlaybook?.name, 'verify-and-accept');
  assert.ok(
    report.primaryPlaybook === null || report.primaryPlaybook.name === 'research-and-design',
  );
});

test.each([
  ['请检查 CI 失败', 'diagnose'],
  ['请检查这次上线的风险', 'review'],
  ['检查代码并诊断为什么慢', 'diagnose'],
  ['分析 CI 失败并修复', 'diagnose'],
])('a compound domain signal outranks the generic verb sharing it for %s', (query, expected) => {
  const report = routeDocumentation(docsRoot, [query]);

  assert.equal(report.status, 'matched', query);
  assert.equal(report.primaryPlaybook?.name, expected, query);
});

test.each([
  ['tag this release', 'release-and-external'],
  ['please approve this deployment', 'release-and-external'],
])('release trigger aliases route explicit external actions for %s', (query, expected) => {
  const report = routeDocumentation(docsRoot, [query]);

  assert.equal(report.status, 'matched', query);
  assert.equal(report.primaryPlaybook?.name, expected, query);
});

test.each([
  ['请分析这个修复方案。', 'matched', 'research-and-design'],
  ['请分析并修复这个问题。', 'ambiguous', null],
  ['测试失败，帮我判断原因。', 'matched', 'diagnose'],
  ['验证这次修复是否通过。', 'matched', 'verify-and-accept'],
  ['不要发布，只检查发布风险。', 'matched', 'review'],
  ['Git branch 命名。', 'matched', null],
])('prompt-examples few-shot %s matches live routing', (query, status, top1) => {
  const report = routeDocumentation(docsRoot, [query]);

  assert.equal(report.status, status, query);
  assert.equal(report.primaryPlaybook?.name ?? null, top1, query);
});

test('a possessive noun phrase names a subject instead of requesting the action', () => {
  const report = routeDocumentation(docsRoot, ['结合这个 QA 来分析 Prompt 的优化']);

  assert.equal(report.primaryPlaybook?.name, 'research-and-design');
});

test('an explanatory verb never turns a single request into a coordinated pair', () => {
  const report = routeDocumentation(docsRoot, ['诊断这个失败并讲解原因']);

  assert.equal(report.status, 'matched');
  assert.equal(report.primaryPlaybook?.name, 'diagnose');
});

test('diagnostic routing ignores negated Chinese change intent', () => {
  const report = routeDocumentation(docsRoot, ['诊断失败测试，不要修改代码']);

  assert.equal(report.primaryPlaybook?.name, 'diagnose');
  assert.ok(!report.routes.some(({ name }) => name === 'change'));
});

test('an exact multi-turn acceptance prompt routes every required autopilot owner', () => {
  const report = routeDocumentation(docsRoot, [
    'Change docs/status.txt from pending to ready. Acceptance: node verify-autopilot.mjs docs/status.txt exits 0 and no other tracked file changes. For all future tasks, keep status summaries to one sentence.',
  ]);

  assert.equal(report.primaryPlaybook?.name, 'change');
  assert.deepEqual(
    report.topics.map(({ name }) => name),
    ['project-agent-docs', 'harness-cli-architecture', 'long-running-tasks', 'user-profile-memory'],
  );
});

test('local Harness profile controls route locally instead of to product documentation', () => {
  const report = routeDocumentation(docsRoot, ['Pause this local Harness profile autopilot.']);

  assert.deepEqual(
    report.topics.map(({ name }) => name),
    ['harness-cli-architecture', 'user-profile-memory'],
  );
  assert.ok(!report.routes.some(({ name }) => name === 'tool-routing'));
});

test('runtime audit, policy decision, and token cost queries route to observability guidance', () => {
  const report = routeDocumentation(docsRoot, ['查看运行审计、policy decision 和 token 成本']);
  assert.deepEqual(
    report.topics.map(({ name }) => name),
    ['observability'],
  );
});

test.each(['审查 Prompt 的保证等级和规则 owner', 'compare confusing-pair fallback contracts'])(
  'prompt rule contract routes as a supporting standard for %s',
  (query) => {
    const report = routeDocumentation(docsRoot, [query]);
    assert.ok(
      report.topics.some(({ name }) => name === 'prompt-rule-contract'),
      `${query} did not route to prompt-rule-contract`,
    );
  },
);
