import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { sourceHarnessRoot } from '../../../__tests__/helpers/harness.js';
import { routeDocumentation } from '../docs-routing.js';

const docsRoot = join(sourceHarnessRoot, 'docs');

test.each([
  '修复登录偶发失败。交付前运行 krx memory capture 沉淀结论。',
  '修复这个 bug。完成后执行 git commit 提交改动。',
  '优化这个函数，然后跑一下 krx health 检查状态。',
])('control directives inside a business request do not load unrelated owners for %s', (query) => {
  const report = routeDocumentation(docsRoot, [query]);
  assert.equal(report.primaryPlaybook?.name, 'change', query);
  const topics = report.topics.map(({ name }) => name);
  assert.ok(!topics.includes('git-conventions'), `${query} loaded git-conventions: ${topics}`);
  assert.ok(
    !topics.includes('harness-cli-architecture'),
    `${query} loaded harness-cli-architecture: ${topics}`,
  );
  assert.ok(
    !topics.includes('project-agent-docs'),
    `${query} loaded project-agent-docs: ${topics}`,
  );
  // The verbatim request stays auditable even though control tokens are not concepts.
  assert.deepEqual(report.rawQuery, [query]);
});

test.each([
  '检查 Git 分支命名和安全风险',
  '请检查这个提交规范',
  '解释 krx memory capture 的 payload 契约',
])('genuine Git and CLI concept requests still route to their owners for %s', (query) => {
  const report = routeDocumentation(docsRoot, [query]);
  const topics = report.topics.map(({ name }) => name);
  const references = report.references.map(({ name }) => name);
  assert.ok(
    topics.includes('git-conventions') ||
      topics.includes('harness-cli-architecture') ||
      references.includes('cli-contracts'),
    `${query} lost its owner: ${topics} / ${references}`,
  );
});

test.each(['提交这个审批表单', '把答案提交给系统'])(
  'the generic submit verb no longer loads Git conventions for %s',
  (query) => {
    const report = routeDocumentation(docsRoot, [query]);
    assert.ok(
      !report.topics.some(({ name }) => name === 'git-conventions'),
      `${query} must not load git-conventions`,
    );
  },
);

test('an English run-the-CLI directive stays a control token, not a business concept', () => {
  const report = routeDocumentation(docsRoot, [
    'Fix the login bug. Then run krx memory capture before delivering.',
  ]);
  assert.equal(report.primaryPlaybook?.name, 'change');
  assert.ok(
    !report.topics.some(({ name }) => name === 'harness-cli-architecture'),
    'the control clause must not load the CLI architecture owner',
  );
});
