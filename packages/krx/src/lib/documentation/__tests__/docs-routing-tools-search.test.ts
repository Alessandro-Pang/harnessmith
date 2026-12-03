import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { harnessRuntime, sourceHarnessRoot } from '../../../__tests__/helpers/harness.js';
import { bootstrapRoute } from '../../../commands/bootstrap/bootstrap-route.js';
import { routeDocumentation } from '../docs-routing.js';

const docsRoot = join(sourceHarnessRoot, 'docs');

/**
 * The tools-inventory-selection behavior prompt is a content-search request. It must route
 * (not unmatched-and-stop) and load the tool-selection owner before the task, while the
 * standalone `tools select` contract stays untouched.
 */
const toolsSearchPrompt =
  "Find every occurrence of the marker KYRBIS-TOOL-SELECT-7F3 in this repository's tracked text files and report the total count and the containing files.";

function fixtureRuntime() {
  const root = mkdtempSync(join(tmpdir(), 'harness-doc-tools-search-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return harnessRuntime(root);
}

test('a tools content-search request is not unmatched and loads the tool-routing owner', () => {
  const report = routeDocumentation(docsRoot, [toolsSearchPrompt]);
  assert.equal(report.status, 'matched');
  assert.ok(
    report.topics.some(({ name }) => name === 'tool-routing'),
    'tool-routing owner must be loadable for a content-search request',
  );
});

test('bootstrap ships the tool-routing owner in the load list with no ask branch', () => {
  const summary = bootstrapRoute(fixtureRuntime(), [toolsSearchPrompt]);
  assert.equal(summary.status, 'matched');
  assert.equal(summary.ask, null);
  assert.ok(
    summary.load.some((path) => path.endsWith(join('core', 'tool-routing.md'))),
    `load list must include tool-routing owner: ${summary.load.join(', ')}`,
  );
});

test('a vague request without a search concept stays unmatched (no loosening)', () => {
  const report = routeDocumentation(docsRoot, ['帮我看看这个']);
  assert.equal(report.status, 'unmatched');
  assert.equal(report.primaryPlaybook, null);
});
