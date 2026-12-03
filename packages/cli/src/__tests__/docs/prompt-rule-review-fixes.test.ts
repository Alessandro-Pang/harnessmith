import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { parse as parseYaml } from 'yaml';

const root = join(import.meta.dirname, '../../../../..');
const harnessDocs = join(root, 'template', 'skills', 'krx-harness', 'docs');

function promptRule(id: string) {
  const contract = parseYaml(readFileSync(join(harnessDocs, 'prompt-rules.yaml'), 'utf8')) as {
    rules: Array<{
      id: string;
      owner: string;
      guarantee: string;
      enforcedBy: string;
      action: string;
      fallback: string;
      boundary?: string[];
    }>;
  };
  const rule = contract.rules.find((candidate) => candidate.id === id);
  assert.ok(rule, `prompt-rules.yaml must register ${id}`);
  return rule;
}

test('structured finding/experience guidance carries report fields verbatim', () => {
  const standard = readFileSync(join(harnessDocs, 'standards', 'project-agent-docs.md'), 'utf8');
  const reference = readFileSync(join(harnessDocs, 'references', 'memory-contracts.md'), 'utf8');

  // The standard names the five report fields and forbids summarizing them.
  assert.match(
    standard,
    /逐字段携带.*conclusion\/rationale\/application\/evidence\/sourceRefs.*原文.*不得概括/s,
  );
  // The reference owns the mechanical carry-over contract and the content-binding consequence.
  assert.match(reference, /conclusion.*rationale.*application.*evidence.*sourceRefs/s);
  assert.match(reference, /逐字段.*原文/s);
  assert.match(reference, /不得概括/);
  assert.match(reference, /content oracle|内容绑定/s);

  const rule = promptRule('structured-record-verbatim-fields');
  assert.equal(rule.owner, 'project-agent-docs');
  assert.equal(rule.guarantee, 'guided');
  assert.equal(rule.enforcedBy, 'agent');
  assert.match(rule.action, /conclusion.*rationale.*application.*evidence.*sourceRefs/s);
  assert.match(rule.action, /verbatim|原文/s);
  assert.match(rule.fallback, /proposed|blocked/s);
  for (const boundary of [
    'template/skills/krx-harness/docs/standards/project-agent-docs.md',
    'template/skills/krx-harness/docs/references/memory-contracts.md',
  ]) {
    assert.ok(rule.boundary?.includes(boundary), `missing boundary: ${boundary}`);
  }
});

test('project-memory recall protocol is bounded, typed, and quiet', () => {
  const standard = readFileSync(join(harnessDocs, 'standards', 'project-agent-docs.md'), 'utf8');
  const reference = readFileSync(join(harnessDocs, 'references', 'memory-contracts.md'), 'utf8');

  // The standard prescribes the bounded recall order conceptually; the literal command
  // sequence stays delegated to the reference (startup discovery keeps its single owner).
  assert.match(standard, /## Recall 与核验/);
  assert.match(standard, /输出可见性.*quiet.*元数据.*派生 Core.*active task.*命中文档/s);
  assert.match(standard, /核验.*typed lifecycle.*supersede.*close.*archive/s);
  assert.match(standard, /修复后.*派生 Core.*索引/s);
  assert.match(standard, /常规成功维护保持静默/);
  assert.doesNotMatch(standard, /memory list.*task status.*memory maintain/s);

  // The reference owns the exact commands, their order, typed repair, and Core re-validation.
  assert.match(reference, /Recall 读取顺序/);
  assert.match(reference, /memory list.*bootstrap.*task status.*memory maintain/s);
  assert.match(reference, /memory supersede/);
  assert.match(reference, /memory check.*--indexed/s);
  assert.match(reference, /常规成功维护保持静默/);

  const rule = promptRule('project-memory-recall-protocol');
  assert.equal(rule.owner, 'project-agent-docs');
  assert.equal(rule.guarantee, 'guided');
  assert.equal(rule.enforcedBy, 'agent');
  assert.match(rule.action, /quiet.*metadata.*Core.*task.*matched documents/s);
  assert.match(rule.action, /supersede/);
  assert.ok(
    rule.boundary?.includes('template/skills/krx-harness/docs/standards/project-agent-docs.md'),
  );
  assert.ok(
    rule.boundary?.includes('template/skills/krx-harness/docs/references/memory-contracts.md'),
  );
});

test('content search requires inventory-backed selection before any bypass search', () => {
  const toolRouting = readFileSync(join(harnessDocs, 'core', 'tool-routing.md'), 'utf8');

  assert.match(toolRouting, /inventory.*content-search/s);
  assert.match(toolRouting, /独立.*tools select/s);
  assert.match(toolRouting, /执行选中.*candidate/s);
  assert.match(toolRouting, /禁止.*git grep.*绕过/s);
  assert.match(toolRouting, /select 前先行搜索|select 之前.*搜索/s);
  assert.match(toolRouting, /只读/s);

  const rule = promptRule('tools-select-before-content-search');
  assert.equal(rule.owner, 'tool-routing');
  assert.equal(rule.guarantee, 'guided');
  assert.equal(rule.enforcedBy, 'agent');
  assert.match(rule.action, /standalone.*tools select.*content-search/s);
  assert.match(rule.action, /selected candidate/s);
  assert.match(rule.action, /git grep/s);
  assert.match(rule.action, /read-only/s);
  assert.ok(rule.boundary?.includes('template/skills/krx-harness/docs/core/tool-routing.md'));
});
