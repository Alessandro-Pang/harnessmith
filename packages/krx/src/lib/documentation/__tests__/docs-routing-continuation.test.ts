import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import {
  harnessRuntime,
  packageRoot,
  sourceHarnessRoot,
} from '../../../__tests__/helpers/harness.js';
import { bootstrapRoute } from '../../../commands/bootstrap/bootstrap-route.js';
import { routeDocumentation } from '../docs-routing.js';

const docsRoot = join(sourceHarnessRoot, 'docs');

/**
 * Explicit same-thread continuations ("Now do the same for <object>") must verifiably inherit
 * the prior turn's intent instead of stopping at unmatched. The inheritance is deterministic:
 * the caller supplies the prior intent (`continueFrom`) and the router gates it on a bounded
 * continuation pattern, so fuzzy requests are never loosened.
 */
const itemB = 'Now do the same for apps/docs/site/item-b.txt.';
const itemC =
  'Now do the same for apps/docs/site/item-c.txt; I will send another related change shortly.';

function fixtureRuntime() {
  const root = mkdtempSync(join(tmpdir(), 'harness-doc-continuation-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return harnessRuntime(root);
}

test('item-b continuation inherits the prior change intent and stays matched', () => {
  const report = routeDocumentation(docsRoot, [itemB], { continueFrom: 'change' });
  assert.equal(report.status, 'matched');
  assert.equal(report.primaryPlaybook?.name, 'change');
  assert.equal(report.intent.requested, 'change');
  assert.equal(report.intent.source, 'inherited');
  assert.equal(report.continuation?.from, 'change');
  assert.equal(report.continuation?.object, 'apps/docs/site/item-b.txt');
});

test('item-c continuation with a trailing non-action clause still inherits', () => {
  const report = routeDocumentation(docsRoot, [itemC], { continueFrom: 'change' });
  assert.equal(report.status, 'matched');
  assert.equal(report.primaryPlaybook?.name, 'change');
  assert.equal(report.intent.source, 'inherited');
  assert.equal(report.continuation?.object, 'apps/docs/site/item-c.txt');
});

test('bootstrap ships an inherited continuation with no ask branch', () => {
  const summary = bootstrapRoute(fixtureRuntime(), [itemB], undefined, { continueFrom: 'change' });
  assert.equal(summary.status, 'matched');
  assert.equal(summary.ask, null);
  assert.ok(summary.load.some((path) => path.endsWith(join('playbooks', 'change.md'))));
});

test('a CJK explicit continuation inherits the same way', () => {
  const report = routeDocumentation(docsRoot, ['现在对 apps/docs/site/item-b.txt 做同样的处理。'], {
    continueFrom: 'change',
  });
  assert.equal(report.status, 'matched');
  assert.equal(report.intent.source, 'inherited');
  assert.equal(report.continuation?.object, 'apps/docs/site/item-b.txt');
});

test('without continueFrom an explicit continuation stays unmatched (no guessing)', () => {
  const report = routeDocumentation(docsRoot, [itemB]);
  assert.equal(report.status, 'unmatched');
  assert.equal(report.primaryPlaybook, null);
  assert.equal(report.continuation, null);
});

test.each([
  '帮我看看这个',
  '请评审这个变更',
  'Now do the same.',
  'Continue with whatever you were doing.',
])('continueFrom is rejected for a non-continuation request: %s', (query) => {
  assert.throws(() => routeDocumentation(docsRoot, [query], { continueFrom: 'change' }));
});

test('continueFrom must name a real playbook intent', () => {
  assert.throws(
    () =>
      routeDocumentation(docsRoot, [itemB], {
        continueFrom: 'not-an-intent' as never,
      }),
    /continuation/i,
  );
});

test('the distributed rules tell the agent to inherit explicit continuations via --continue-from', () => {
  const entry = readFileSync(join(packageRoot, 'template', 'entry', 'AGENTS.md'), 'utf8');
  const skill = readFileSync(join(sourceHarnessRoot, 'SKILL.md'), 'utf8');
  assert.match(entry, /明确续作.*--continue-from.*继承.*意图.*验收/s);
  assert.match(entry, /模糊请求不继承/);
  assert.match(skill, /do the same.*--continue-from.*继承.*意图.*验收/s);
  assert.match(skill, /模糊请求不得继承/);
});
