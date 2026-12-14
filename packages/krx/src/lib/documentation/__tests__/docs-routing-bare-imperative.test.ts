import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { sourceHarnessRoot } from '../../../__tests__/helpers/harness.js';
import { routeDocumentation } from '../docs-routing.js';

const docsRoot = join(sourceHarnessRoot, 'docs');

/**
 * Ordinary bare imperatives must reach a playbook. A request whose verb is not at
 * the clause start, or whose verb has no polite prefix, previously stayed unmatched
 * and forced the agent to stop and ask which action the user wanted.
 */
const bareImperatives: Array<[string, string]> = [
  ['给设置页加一个深色模式开关', 'change'],
  ['加一个导出 CSV 的功能', 'change'],
  ['把这段代码重构一下', 'change'],
  ['写一个单元测试覆盖这个函数', 'change'],
  ['创建一个新的 API 路由', 'change'],
  ['更新依赖版本', 'change'],
  ['删除废弃的接口', 'change'],
  ['调整一下超时时间', 'change'],
  ['帮我写一个 commit', 'change'],
  ['把 monorepo 迁移到 pnpm workspace', 'release-and-external'],
  ['把这个服务部署到生产', 'release-and-external'],
  ['解释一下这个函数的作用', 'understand-and-map'],
  ['跑一下回归测试确认没有破坏', 'verify-and-accept'],
  ['code review 一下这个分支', 'review'],
];

test.each(bareImperatives)('a bare imperative routes to its playbook: %s', (query, expected) => {
  const report = routeDocumentation(docsRoot, [query]);

  assert.equal(report.status, 'matched', query);
  assert.equal(report.primaryPlaybook?.name, expected, query);
  assert.deepEqual(report.ambiguity, [], query);
});

test('an explicit intent survives an unrelated negated mention of the same action', () => {
  const query = '评审、分析当前完整项目的设计和实现，不要为了速度从而降低评审精度';
  const report = routeDocumentation(docsRoot, [query], { intent: 'review' });

  assert.equal(report.status, 'matched');
  assert.equal(report.primaryPlaybook?.name, 'review');
  assert.deepEqual(report.ambiguity, []);
});

test('a pathological repetition stays bounded and keeps its leading request position', () => {
  const repeated = '评审 '.repeat(20_000);
  const started = Date.now();
  const report = routeDocumentation(docsRoot, [repeated]);
  const elapsed = Date.now() - started;

  assert.equal(report.status, 'matched');
  assert.equal(report.primaryPlaybook?.name, 'review');
  assert.ok(elapsed < 5_000, `routing a ${repeated.length} character term took ${elapsed} ms`);
});
