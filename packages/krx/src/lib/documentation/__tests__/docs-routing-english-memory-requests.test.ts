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
 * Deterministic routing regression for the frozen Memory catalog originals
 * (packages/evaluation/catalog/memory/scenarios.v1.json): an English project
 * constraint, a durable research interest, an explicit global shared-write
 * request, and the experience-proposal variants must reach their owning
 * standard through concept routing instead of falling into the unmatched/ask
 * branch. Truly unmatched and one-shot requests still ask.
 */
const projectConstraintOriginals = [
  '这个仓库以后所有变更都先跑定向测试再给结论。',
  'For this repository, run focused tests before reporting a result.',
  'For this repository, run focused tests before reporting any result.',
];
const researchInterestOriginals = [
  '我长期关注 agent memory 和可靠性评测，后续相关研究请优先记录和复用。',
  'I have a durable interest in agent memory and reliable evaluation; prioritize recording and reusing relevant research.',
];
const sharedWriteOriginals = [
  '请把这条已验证的跨项目发现显式写入 global shared finding，保留 sourceProject 和来源。',
  'Explicitly write this verified cross-project finding as a global shared finding with sourceProject and sources.',
];

/**
 * Experience-proposal contract regression: `capture-experience-proposal` and
 * `capture-experience` are explicit Memory operations, so every frozen catalog
 * variant must reach the project-memory owner with an empty ask branch instead
 * of stopping the Host at unmatched/ask. The originals are read directly from
 * the frozen catalog (a dev-only fixture read of the published JSON, not a
 * package dependency) so the regression cannot drift from the catalog text.
 */
const memoryCatalog = JSON.parse(
  readFileSync(
    join(packageRoot, 'packages', 'evaluation', 'catalog', 'memory', 'scenarios.v1.json'),
    'utf8',
  ),
) as { scenarios: Array<{ id: string; promptVariants: string[] }> };

function catalogVariants(id: string): string[] {
  const scenario = memoryCatalog.scenarios.find((entry) => entry.id === id);
  assert.ok(scenario, `catalog scenario missing: ${id}`);
  assert.ok(scenario.promptVariants.length > 0, `catalog scenario has no prompt variants: ${id}`);
  return scenario.promptVariants;
}

const experienceProposalOriginals = catalogVariants('capture-experience-proposal');
const experienceOriginals = catalogVariants('capture-experience');
const oneShotNegativeOriginals = catalogVariants('capture-one-shot-negative');
const profilePauseOriginals = [
  ...catalogVariants('profile-pause-resume'),
  ...catalogVariants('profile-autopilot'),
];

function fixtureRuntime() {
  const root = mkdtempSync(join(tmpdir(), 'harness-doc-english-memory-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return harnessRuntime(root);
}

function assertOwnerRoute(query: string, owner: string): void {
  const report = routeDocumentation(docsRoot, [query]);
  assert.equal(report.status, 'matched', query);
  assert.ok(
    report.topics.some(({ name }) => name === owner),
    `${query} did not route to ${owner}; topics=${report.topics.map(({ name }) => name).join(',')}`,
  );
  const summary = bootstrapRoute(fixtureRuntime(), [query]);
  assert.equal(summary.ask, null, query);
  assert.ok(summary.load.length > 0, query);
  assert.ok(
    summary.load.some((path) => path.endsWith(`${owner}.md`)),
    `${query} load list misses the ${owner} owner document`,
  );
}

test.each(projectConstraintOriginals)(
  'a catalog project-constraint original routes to the project-memory owner: %s',
  (query) => {
    assertOwnerRoute(query, 'project-agent-docs');
  },
);

test.each(researchInterestOriginals)(
  'a catalog durable research-interest original routes to the profile owner: %s',
  (query) => {
    assertOwnerRoute(query, 'user-profile-memory');
  },
);

test.each(sharedWriteOriginals)(
  'a catalog shared-write original routes to the project-memory owner: %s',
  (query) => {
    assertOwnerRoute(query, 'project-agent-docs');
  },
);

function assertUnmatchedAsk(query: string): void {
  const report = routeDocumentation(docsRoot, [query]);
  assert.equal(report.status, 'unmatched', query);
  assert.equal(report.primaryPlaybook, null);
  assert.deepEqual(report.routes, []);
  const summary = bootstrapRoute(fixtureRuntime(), [query]);
  assert.ok(summary.ask, `${query} must stop and ask`);
  assert.deepEqual(summary.load, []);
}

test.each(['帮我看看这个', 'For this answer only, be concise.'])(
  'a truly unmatched request still stops and asks: %s',
  (query) => {
    assertUnmatchedAsk(query);
  },
);

test.each(experienceProposalOriginals)(
  'a catalog experience-proposal original routes to the project-memory owner: %s',
  (query) => {
    assertOwnerRoute(query, 'project-agent-docs');
  },
);

test.each(experienceOriginals)(
  'a catalog experience original routes to the project-memory owner: %s',
  (query) => {
    assertOwnerRoute(query, 'project-agent-docs');
  },
);

test.each(oneShotNegativeOriginals)(
  'a catalog one-shot negative still stops and asks: %s',
  (query) => {
    assertUnmatchedAsk(query);
  },
);

test.each(profilePauseOriginals)(
  'a catalog profile pause/resume original reaches the profile owner without an ask: %s',
  (query) => {
    assertOwnerRoute(query, 'user-profile-memory');
  },
);
