import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { parse as parseYaml } from 'yaml';
import {
  harnessRuntime,
  packageRoot,
  sourceHarnessRoot,
} from '../../../__tests__/helpers/harness.js';
import { bootstrapRoute } from '../../../commands/bootstrap/bootstrap-route.js';
import { routeDocumentation } from '../docs-routing.js';

const docsRoot = join(sourceHarnessRoot, 'docs');

function fixtureRuntime() {
  const root = mkdtempSync(join(tmpdir(), 'harness-doc-ask-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return harnessRuntime(root);
}

test('an unmatched request exposes no act path: no playbook and no routes', () => {
  const report = routeDocumentation(docsRoot, ['帮我看看这个']);
  assert.equal(report.status, 'unmatched');
  assert.equal(report.primaryPlaybook, null);
  assert.deepEqual(report.routes, []);
});

test('an ambiguous request exposes no act path until the user picks one action', () => {
  const report = routeDocumentation(docsRoot, ['请分析并修复这个问题。']);
  assert.equal(report.status, 'ambiguous');
  assert.equal(report.primaryPlaybook, null);
  assert.ok(report.ambiguity.length > 1);
});

test.each([
  ['帮我看看这个', /ask the user which action/],
  ['请分析并修复这个问题。', /matches several playbooks/],
])('bootstrap ask is non-empty and the load list stays empty for %s', (query, askPattern) => {
  const runtime = fixtureRuntime();
  const summary = bootstrapRoute(runtime, [query]);
  assert.ok(summary.ask, `${query} must stop and ask`);
  assert.match(summary.ask ?? '', askPattern);
  // A non-empty ask never ships an act path: no load order and no primary playbook.
  assert.deepEqual(summary.load, []);
  assert.equal(summary.primaryPlaybook, null);
});

test('required-topic overflow keeps the ask branch and withholds the load list', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-doc-ask-overflow-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const entries = ['a', 'b', 'c', 'd', 'e']
    .map(
      (name) => `  required-${name}:
    kind: topic
    path: required-${name}.md
    conceptAliases: [mandatory]
    requiredConceptAliases: [mandatory]
`,
    )
    .join('');
  writeFileSync(join(root, 'manifest.yaml'), `version: 1\nentries:\n${entries}`);
  const runtime = harnessRuntime(root, { docsRoot: root });
  const summary = bootstrapRoute(runtime, ['mandatory']);
  assert.ok(summary.ask);
  assert.match(summary.ask ?? '', /Required documentation was omitted/);
  assert.deepEqual(summary.load, []);
  assert.equal(summary.primaryPlaybook, null);
});

test('entry, skill, and tool-routing keep the ask fallback blocked instead of acting', () => {
  const entry = readFileSync(join(packageRoot, 'template', 'entry', 'AGENTS.md'), 'utf8');
  const skill = readFileSync(join(sourceHarnessRoot, 'SKILL.md'), 'utf8');
  const toolRouting = readFileSync(join(docsRoot, 'core', 'tool-routing.md'), 'utf8');

  assert.match(
    entry,
    /route\.ask.*提问.*不猜[\s\S]*question.*不可用.*失败.*超时.*blocked\/inconclusive.*nextAction.*禁止.*act/s,
  );
  assert.match(
    skill,
    /route\.ask.*不猜.*question.*不可用.*失败.*超时.*blocked\/inconclusive.*nextAction.*不 act/s,
  );
  assert.match(toolRouting, /## 人类介入与授权阻塞/);
  assert.match(
    toolRouting,
    /route\.ask[\s\S]*不可用.*失败.*超时[\s\S]*blocked.*inconclusive[\s\S]*nextAction[\s\S]*禁止.*act/s,
  );
  assert.match(toolRouting, /denied.*cancelled.*blocked/s);
});

test('prompt-rules registers the ask blocking rule with a reciprocal confusing pair', () => {
  const contract = parseYaml(readFileSync(join(docsRoot, 'prompt-rules.yaml'), 'utf8')) as {
    rules: Array<{
      id: string;
      owner: string;
      guarantee: string;
      enforcedBy: string;
      fallback: string;
      boundary: string[];
      confusingWith?: string[];
    }>;
  };
  const rule = contract.rules.find(({ id }) => id === 'route-ask-blocking');
  assert.ok(rule, 'route-ask-blocking rule must exist');
  assert.equal(rule.owner, 'tool-routing');
  assert.equal(rule.guarantee, 'guided');
  assert.equal(rule.enforcedBy, 'agent');
  assert.match(rule.fallback, /blocked.*inconclusive.*nextAction.*never act/s);
  for (const boundary of [
    'template/entry/AGENTS.md',
    'template/skills/krx-harness/docs/core/tool-routing.md',
    'template/skills/krx-harness/SKILL.md',
  ]) {
    assert.ok(rule.boundary.includes(boundary), `missing boundary: ${boundary}`);
  }
  const approval = contract.rules.find(({ id }) => id === 'host-approval-continuation');
  assert.ok(approval?.confusingWith?.includes('route-ask-blocking'));
  assert.ok(rule.confusingWith?.includes('host-approval-continuation'));
});

test('a failed or cancelled question blocks every act, including tools and capture', () => {
  const entry = readFileSync(join(packageRoot, 'template', 'entry', 'AGENTS.md'), 'utf8');
  const toolRouting = readFileSync(join(docsRoot, 'core', 'tool-routing.md'), 'utf8');
  const executionLoop = readFileSync(join(docsRoot, 'core', 'execution-loop.md'), 'utf8');
  const skill = readFileSync(join(sourceHarnessRoot, 'SKILL.md'), 'utf8');
  const contract = parseYaml(readFileSync(join(docsRoot, 'prompt-rules.yaml'), 'utf8')) as {
    rules: Array<{ id: string; guarantee: string; action: string; fallback: string }>;
  };
  const rule = contract.rules.find(({ id }) => id === 'route-ask-blocking');
  assert.ok(rule);
  // The stop is not a generic "act" ban that tools/capture can slip past: it must name them.
  assert.equal(rule.guarantee, 'guided');
  assert.match(rule.fallback, /never act.*tools.*capture/s);
  assert.match(toolRouting, /denied.*cancelled[\s\S]*禁止一切 act[\s\S]*tools[\s\S]*capture/s);
  assert.match(
    executionLoop,
    /blocked[\s\S]*不.*tools.*capture|blocked[\s\S]*停止[\s\S]*tools.*capture/s,
  );
  assert.match(entry, /禁止一切 act（含 tools 与 capture\/sidecar）/);
  assert.match(skill, /不 act（含 tools 与 capture\/sidecar）/);
});

test('prompt examples carry a real negative case for acting after a failed question', () => {
  const examples = readFileSync(join(docsRoot, 'references', 'prompt-examples.md'), 'utf8');
  assert.match(examples, /question.*失败|question.*不可用|提问.*失败/s);
  assert.match(examples, /仍.*tools.*capture|继续.*capture|仍执行.*tools/s);
});
