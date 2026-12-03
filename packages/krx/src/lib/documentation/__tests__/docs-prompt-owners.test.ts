import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { packageRoot, sourceHarnessRoot } from '../../../__tests__/helpers/harness.js';
import { routeDocumentation } from '../docs-routing.js';

const docsRoot = join(sourceHarnessRoot, 'docs');
const entry = readFileSync(join(packageRoot, 'template', 'entry', 'AGENTS.md'), 'utf8');
const skill = readFileSync(join(sourceHarnessRoot, 'SKILL.md'), 'utf8');
const executionLoop = readFileSync(join(docsRoot, 'core', 'execution-loop.md'), 'utf8');
const operatingModel = readFileSync(join(docsRoot, 'core', 'operating-model.md'), 'utf8');

test('sidecar candidates after the initial route dynamically load their owning standards', () => {
  assert.match(executionLoop, /sidecar 候选[\s\S]*加载[\s\S]*owner/s);
  assert.match(skill, /sidecar 候选[\s\S]*动态加载[\s\S]*owner/s);
  for (const ownerPath of [
    'docs/standards/project-agent-docs.md',
    'docs/core/long-running-tasks.md',
    'docs/standards/user-profile-memory.md',
  ]) {
    assert.ok(skill.includes(ownerPath), `skill must point at ${ownerPath}`);
  }
  // Bounded re-route instead of a wholesale docs load.
  assert.match(skill, /route --json[\s\S]*只读返回的 owner 路径[\s\S]*不整体加载/s);
});

test.each([
  ['把这个高价值分析沉淀到项目记忆', 'project-agent-docs'],
  ['阶段交接后继续推进', 'long-running-tasks'],
  ['更新用户画像的编码风格偏好', 'user-profile-memory'],
])('a sidecar candidate query routes to its owner %s', (query, owner) => {
  const report = routeDocumentation(docsRoot, [query]);
  assert.ok(
    report.topics.some(({ name }) => name === owner),
    `${query} did not route to ${owner}`,
  );
});

test('ordinary replies carry no bootstrap status line; diagnostics use telemetry', () => {
  assert.doesNotMatch(entry, /bootstrap=/);
  assert.doesNotMatch(entry, /首条回复的第一行输出/);
  assert.match(entry, /普通回复不输出 Harness 内部状态行/);
  assert.match(entry, /诊断.*运行审计.*telemetry|诊断.*telemetry/s);
});

test('the turn-end protocol has one owner; execution-loop and skill keep summary pointers', () => {
  // The normative pipeline lives in the project Memory standard only.
  assert.match(executionLoop, /standards\/project-agent-docs\.md/);
  assert.doesNotMatch(
    executionLoop,
    /discover-candidates|evaluate-capture|capture-input|capture-finding|capture-experience/,
  );
  assert.match(
    executionLoop,
    /每个用户回合[\s\S]*deliver.*前[\s\S]*有界.*Memory 判定[\s\S]*typed writer/,
  );
  assert.match(executionLoop, /宿主没有 turn-end\/session-end hook.*自行调用\s+Harness CLI/s);
  // The skill may name the entry commands, but must not restate the owner protocol.
  assert.doesNotMatch(
    skill,
    /discover-candidates|evaluate-capture|静默沉淀|可认领的 schema 2 快照/,
  );
  assert.match(skill, /standards\/project-agent-docs\.md/);
  assert.match(skill, /core\/long-running-tasks\.md/);
  assert.match(skill, /standards\/user-profile-memory\.md/);
});

test('the first profile read classifies uninitialized, unavailable, and invalid with bounded degradation', () => {
  assert.match(
    entry,
    /profile-list[\s\S]*uninitialized.*继续[\s\S]*unavailable.*有界降级.*inconclusive[\s\S]*invalid.*fail-closed[\s\S]*不反向读.*bundle/s,
  );
  assert.match(
    operatingModel,
    /uninitialized.*unavailable.*有界降级.*inconclusive.*invalid.*fail-closed.*不反向读.*bundle/s,
  );
  assert.doesNotMatch(entry, /返回 uninitialized 时继续。不得读取旧/);
});

test('prompt-rules registers the profile read degradation rule under the profile owner', () => {
  const contract = parseYaml(readFileSync(join(docsRoot, 'prompt-rules.yaml'), 'utf8')) as {
    rules: Array<{
      id: string;
      owner: string;
      guarantee: string;
      enforcedBy: string;
      action: string;
      fallback: string;
      boundary: string[];
    }>;
  };
  const rule = contract.rules.find(({ id }) => id === 'profile-read-degradation');
  assert.ok(rule, 'profile-read-degradation rule must exist');
  assert.equal(rule.owner, 'user-profile-memory');
  assert.equal(rule.guarantee, 'guided');
  assert.equal(rule.enforcedBy, 'agent');
  assert.match(rule.action, /uninitialized.*unavailable.*inconclusive.*invalid.*fail closed/s);
  assert.match(rule.fallback, /profile\.md.*bundle|bundle.*profile\.md/s);
  assert.ok(rule.boundary.includes('template/entry/AGENTS.md'));
  assert.ok(rule.boundary.includes('template/skills/krx-harness/docs/core/operating-model.md'));
});

test('the sidecar eligibility rule requires loading the owner when candidates appear late', () => {
  const contract = parseYaml(readFileSync(join(docsRoot, 'prompt-rules.yaml'), 'utf8')) as {
    rules: Array<{ id: string; action: string }>;
  };
  const rule = contract.rules.find(({ id }) => id === 'sidecar-write-eligibility');
  assert.ok(rule);
  assert.match(rule.action, /initial route[\s\S]*owner|owner[\s\S]*initial route/s);
});
