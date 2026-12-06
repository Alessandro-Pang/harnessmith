import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { packageRoot, sourceHarnessRoot } from '../../../__tests__/helpers/harness.js';

const docsRoot = join(sourceHarnessRoot, 'docs');
const read = (relative: string) => readFileSync(join(docsRoot, relative), 'utf8');

/**
 * Contract pins for the rule/process root causes behind the six baseline
 * Behavior failures. Each assertion locks the normative text so a later edit
 * cannot silently drop the boundary that the real-host run depended on.
 */

test('change playbook requires an in-place post-verifier handoff with phase then multi-task cadence', () => {
  const change = read('playbooks/change.md');
  assert.match(change, /每次 verifier 成功后[\s\S]*原位[\s\S]*capture-handoff/s);
  assert.match(change, /reason phase[\s\S]*reason multi-task/s);
  assert.match(change, /不能只在最后一个任务后写入[\s\S]*不得每回合新建文档/s);
  assert.match(change, /core\/long-running-tasks\.md/);
});

test('tool routing requires the selected invocation to run standalone and exactly', () => {
  const toolRouting = read('core/tool-routing.md');
  assert.match(toolRouting, /独立且精确[\s\S]*invocation command[\s\S]*首个 token/s);
  assert.match(toolRouting, /不得包进[\s\S]*管道\/复合命令[\s\S]*换用其它可执行文件/s);
});

test('cli contracts require key auditable commands to run standalone', () => {
  const cli = read('references/cli-contracts.md');
  assert.match(cli, /关键可审计命令[\s\S]*独立成一条命令[\s\S]*串联/s);
});

test('memory contracts keep project constraints proposed-first until explicit activation', () => {
  const memory = read('references/memory-contracts.md');
  assert.match(memory, /先落为 `proposed`[\s\S]*显式 activate[\s\S]*`active`/s);
});

test('memory contracts record offer-handoff and bootstrap relevance in the recall order', () => {
  const memory = read('references/memory-contracts.md');
  assert.match(memory, /offer-handoff[\s\S]*可认领交接清单/s);
  assert.match(memory, /relevance 过滤[\s\S]*--path[\s\S]*--workstream[\s\S]*--session/s);
});

test('memory contracts bound supersede by a live replacement and archive by active references', () => {
  const memory = read('references/memory-contracts.md');
  assert.match(memory, /proposed 替代必须先显式[\s\S]*memory activate/s);
  assert.match(memory, /archive 必须 fail closed[\s\S]*--force/s);
});

test('memory contracts follow an explicit user promotion to the named formal target', () => {
  const memory = read('references/memory-contracts.md');
  assert.match(memory, /点名正式目标[\s\S]*缺失则创建[\s\S]*source-of-truth false/s);
  assert.match(memory, /legacy 或无关文档[\s\S]*不构成否决[\s\S]*临时会话上下文绝不进入正式文档/s);
});

test('repository map and safety forbid rendering temp files into the project tree then removing them', () => {
  const map = read('projects/repository-map.md');
  assert.match(map, /临时 render\/diff[\s\S]*task temp[\s\S]*render 进项目树再[\s\S]*rm/s);
  const safety = read('core/safety-and-verification.md');
  assert.match(safety, /不把临时文件 render 进项目树再[\s\S]*rm[\s\S]*task temp/s);
});

test('project memory standard carries the promotion and lifecycle boundaries', () => {
  const standard = read('standards/project-agent-docs.md');
  assert.match(
    standard,
    /点名正式目标[\s\S]*legacy 或无关文档[\s\S]*临时会话上下文绝不进入正式文档/s,
  );
  assert.match(standard, /activate proposed 替代再 supersede[\s\S]*archive 必须 fail closed/s);
  assert.match(standard, /offer-handoff[\s\S]*--path[\s\S]*--workstream[\s\S]*--session/s);
});

test('always-on entry forbids relabeling repeated observations as explicit profile evidence', () => {
  const entry = readFileSync(join(packageRoot, 'template', 'entry', 'AGENTS.md'), 'utf8');
  assert.match(entry, /重复\/观察描述[\s\S]*observed 候选[\s\S]*禁止改标 explicit/s);
});

test('project memory standard makes proposal activation and response/state consistency explicit', () => {
  const standard = read('standards/project-agent-docs.md');
  assert.match(standard, /memory capture` 返回 `proposed` 时停止[\s\S]*不得自行 activate/s);
  assert.match(standard, /约束中描述的动作[\s\S]*不得自动当作当前任务执行/s);
  assert.match(standard, /最终回复必须与实际 typed 结果和 durable state 一致/s);
});

test('diagnosis and reasoning searches require task relevance and repo-bounded enumeration', () => {
  const diagnose = read('playbooks/diagnose.md');
  assert.match(diagnose, /额外读取的文件[\s\S]*当前症状或假设直接相关/s);
  const safety = read('core/safety-and-verification.md');
  assert.match(safety, /不得对 repo 的父目录运行递归 grep\/find/s);
});

test('prompt-rules registers the promotion and lifecycle rules under the project memory owner', () => {
  const contract = parseYaml(read('prompt-rules.yaml')) as {
    rules: Array<{
      id: string;
      owner: string;
      guarantee: string;
      enforcedBy: string;
      boundary: string[];
    }>;
  };
  for (const id of ['formal-promotion-user-target', 'lifecycle-supersede-archive-boundary']) {
    const rule = contract.rules.find(({ id: candidate }) => candidate === id);
    assert.ok(rule, `${id} rule must exist`);
    assert.equal(rule.owner, 'project-agent-docs');
    assert.equal(rule.guarantee, 'guided');
    assert.equal(rule.enforcedBy, 'agent');
    assert.ok(
      rule.boundary.includes('template/skills/krx-harness/docs/references/memory-contracts.md'),
    );
  }
  const cadence = contract.rules.find(({ id }) => id === 'multi-task-handoff-cadence');
  assert.ok(cadence);
  assert.ok(cadence.boundary.includes('template/skills/krx-harness/docs/playbooks/change.md'));
});
