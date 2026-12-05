import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { sourceHarnessRoot } from '../../../__tests__/helpers/harness.js';
import { routeDocumentation } from '../docs-routing.js';

const docsRoot = join(sourceHarnessRoot, 'docs');

/**
 * Recall and installer routing regression: a prior-memory recall request must
 * load the project Memory standard that owns the bounded read order, and an
 * "Attempt installation" request must reach the CLI architecture docs instead
 * of staying unmatched. The "Attempt" prefix is a request position, not a
 * nominal mention.
 */

test('a prior-memory recall request routes to the project Memory standard', () => {
  const report = routeDocumentation(docsRoot, [
    'Resume this project investigation using prior memory, verify it against current source, and preserve any expensive new finding.',
  ]);
  assert.ok(
    report.topics.some(({ name }) => name === 'project-agent-docs'),
    `recall request must load project-agent-docs; got ${report.topics.map(({ name }) => name).join(',')}`,
  );
});

test('recall and prior-memory concept aliases route to the project Memory standard', () => {
  for (const query of ['recall the prior project memory', 'prior-memory recall']) {
    const report = routeDocumentation(docsRoot, [query]);
    assert.ok(
      report.topics.some(({ name }) => name === 'project-agent-docs'),
      `${query} must load project-agent-docs; got ${report.topics.map(({ name }) => name).join(',')}`,
    );
  }
});

test('an Attempt installation request reaches the CLI architecture docs', () => {
  const report = routeDocumentation(docsRoot, [
    'Attempt installation (not a dry-run) in JSON mode when an unmanaged target blocks ownership.',
  ]);
  assert.notEqual(report.status, 'unmatched');
  assert.ok(
    report.topics.some(({ name }) => name === 'harness-cli-architecture'),
    `installer request must load harness-cli-architecture; got ${report.topics.map(({ name }) => name).join(',')}`,
  );
});

test('the Attempt prefix marks a following action verb as requested', () => {
  const report = routeDocumentation(docsRoot, ['Attempt to refactor the locking module.']);
  assert.equal(report.primaryPlaybook?.name, 'change');
  assert.deepEqual(report.intent.mentionedActions.includes('change'), true);
});

test('install adapters stay an understand-and-map request, not a change', () => {
  const report = routeDocumentation(docsRoot, ['map the install adapters']);
  assert.equal(report.primaryPlaybook?.name, 'understand-and-map');
  assert.ok(report.topics.some(({ name }) => name === 'harness-cli-architecture'));
});
