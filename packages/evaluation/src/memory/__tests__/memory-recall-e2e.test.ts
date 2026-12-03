/**
 * Deterministic end-to-end recall coverage against the real working-tree Runtime:
 *
 *   memory search scan/fulltext + explicit --refresh-index recall, and
 *   bootstrap / memory list bounded recall of the same durable records.
 *
 * Recall claims are cross-checked against the independent read-only schema-2
 * oracle: every returned match must bind to a live DB row and body. Known-bad
 * checks prove fulltext fails closed without an index, a stale index never
 * silently serves old results, and unbound checkout content is never read.
 * No model, no network, no dist rebuild.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  bodyReference,
  captureActiveInput,
  captureChatEvent,
  createRuntimeFixture,
  type RuntimeFixture,
} from './support/memory-runtime-fixture.js';
import type { MemorySearchMatch, MemorySearchReport } from './support/memory-search-types.js';

const constraintText = '这个仓库以后所有变更都先跑定向测试再给结论。 recallmarkeralpha';
const replacementText = '这个仓库以后所有变更都必须先跑完整测试再发布。 recallmarkerbeta';

function search(
  fixture: RuntimeFixture,
  query: string,
  options: string[],
): { exitCode: number; stdout: string; stderr: string; report: MemorySearchReport | null } {
  const result = fixture.run(['memory', 'search', fixture.repo, query, ...options, '--json']);
  let report: MemorySearchReport | null = null;
  try {
    report = JSON.parse(result.stdout) as MemorySearchReport;
  } catch {
    report = null;
  }
  return { ...result, report };
}

/** Every recalled match must bind to a live durable row and present body. */
function assertMatchesBindToStore(fixture: RuntimeFixture, report: MemorySearchReport): void {
  const store = fixture.store();
  assert.ok(report.matches.length > 0, 'expected at least one recall match');
  for (const match of report.matches) {
    const row = store.documents.find((document) => document.memory_id === match.memoryId);
    assert.ok(row, `recalled id ${match.memoryId} must exist in memory_documents`);
    assert.equal(row.status, 'active');
    assert.equal(match.bodyPath, row.body_path);
    assert.ok(store.bodies[row.body_path]?.present, 'recalled body must be present');
  }
}

function recalledIds(report: MemorySearchReport): string[] {
  return [...new Set(report.matches.map((match: MemorySearchMatch) => match.memoryId))];
}

test('scan and refreshed fulltext recall the same record; stale indexes fail closed or fall back', {
  timeout: 120_000,
}, () => {
  const fixture = createRuntimeFixture();
  // Recall binds active durable records; proposal-first capture seeds must be
  // explicitly activated through the real `memory activate` CLI.
  const first = captureActiveInput(fixture, constraintText, 'seed-a');

  // Bounded scan works without any index.
  const scan = search(fixture, '定向测试', ['--mode', 'scan']);
  assert.equal(scan.exitCode, 0);
  assert.ok(scan.report);
  assert.equal(scan.report.retrieval.usedMode, 'scan');
  assert.equal(scan.report.retrieval.indexStatus, 'not-requested');
  assert.ok(recalledIds(scan.report).includes(first.memoryId));
  assert.ok(scan.report.matches.some((match) => match.text.includes('定向测试')));
  assertMatchesBindToStore(fixture, scan.report);

  // Known-bad: explicit fulltext without an index must fail, never silently scan.
  const missing = search(fixture, '定向测试', ['--mode', 'fulltext']);
  assert.notEqual(missing.exitCode, 0);
  assert.match(missing.stderr, /index is missing/u);
  assert.equal(missing.report, null);

  // auto degrades to a bounded scan with an explicit fallback reason.
  const autoFallback = search(fixture, '定向测试', ['--mode', 'auto']);
  assert.equal(autoFallback.exitCode, 0);
  assert.ok(autoFallback.report);
  assert.equal(autoFallback.report.retrieval.usedMode, 'scan');
  assert.equal(autoFallback.report.retrieval.indexStatus, 'missing');
  assert.equal(typeof autoFallback.report.retrieval.fallbackReason, 'string');
  assert.ok(recalledIds(autoFallback.report).includes(first.memoryId));

  // Explicit refresh builds the index; fulltext then recalls the same record.
  const refreshed = search(fixture, '定向测试', ['--mode', 'fulltext', '--refresh-index']);
  assert.equal(refreshed.exitCode, 0);
  assert.ok(refreshed.report);
  assert.equal(refreshed.report.retrieval.usedMode, 'fulltext');
  assert.equal(refreshed.report.retrieval.indexStatus, 'refreshed');
  assert.ok(recalledIds(refreshed.report).includes(first.memoryId));
  assertMatchesBindToStore(fixture, refreshed.report);

  const ready = search(fixture, '定向测试', ['--mode', 'auto']);
  assert.equal(ready.exitCode, 0);
  assert.ok(ready.report);
  assert.equal(ready.report.retrieval.usedMode, 'fulltext');
  assert.equal(ready.report.retrieval.indexStatus, 'ready');
  assert.ok(recalledIds(ready.report).includes(first.memoryId));

  // A new durable record is recallable by scan immediately; the unchanged index
  // is stale and must never silently serve the old corpus. Unique ASCII markers
  // give an unambiguous per-record discrimination target.
  const second = captureActiveInput(fixture, replacementText, 'seed-b');
  const scanNew = search(fixture, 'recallmarkerbeta', ['--mode', 'scan']);
  assert.equal(scanNew.exitCode, 0);
  assert.ok(scanNew.report);
  assert.deepEqual(recalledIds(scanNew.report), [second.memoryId]);

  const staleAuto = search(fixture, 'recallmarkerbeta', ['--mode', 'auto']);
  assert.equal(staleAuto.exitCode, 0);
  assert.ok(staleAuto.report);
  assert.equal(staleAuto.report.retrieval.indexStatus, 'stale');
  assert.equal(staleAuto.report.retrieval.usedMode, 'scan');
  assert.ok(recalledIds(staleAuto.report).includes(second.memoryId));

  const staleFulltext = search(fixture, 'recallmarkerbeta', ['--mode', 'fulltext']);
  assert.notEqual(staleFulltext.exitCode, 0);
  assert.match(staleFulltext.stderr, /stale/u);

  const rebuilt = search(fixture, 'recallmarkerbeta', ['--mode', 'fulltext', '--refresh-index']);
  assert.equal(rebuilt.exitCode, 0);
  assert.ok(rebuilt.report);
  assert.deepEqual(recalledIds(rebuilt.report), [second.memoryId]);
  const stillFirst = search(fixture, 'recallmarkeralpha', ['--mode', 'fulltext']);
  assert.equal(stillFirst.exitCode, 0);
  assert.ok(stillFirst.report);
  assert.deepEqual(recalledIds(stillFirst.report), [first.memoryId]);

  // A miss is a bounded empty result, never an assertion of non-existence.
  const absent = search(fixture, 'zzz绝不存在的词', ['--mode', 'scan']);
  assert.equal(absent.exitCode, 1);
  assert.ok(absent.report);
  assert.deepEqual(absent.report.matches, []);
  assert.equal(absent.report.truncated, false);
  assert.deepEqual(absent.report.inconclusive, []);
});

test('bootstrap and memory list recall only durable records within their budgets', {
  timeout: 120_000,
}, () => {
  const fixture = createRuntimeFixture();
  const texts = [constraintText, replacementText, '这个仓库以后所有提交都必须附带测试证据。'];
  const ids = texts.map(
    (text, index) => captureActiveInput(fixture, text, `seed-${index}`).memoryId,
  );
  fixture.json([
    'memory',
    'reconcile-profile',
    '--payload-file',
    fixture.payload('profile', {
      key: 'communication.conclusion-first',
      conclusion: 'Start reviews with the conclusion.',
      evidence: 'explicit',
      confidence: 'high',
    }),
    '--json',
  ]);
  const store = fixture.store();
  assert.equal(store.documents.length, 3);

  // Full bootstrap: metadata/core/recommendations all bind to the observed store.
  const full = fixture.json(['bootstrap', '--project', fixture.repo, '--detail', 'full', '--json']);
  assert.equal((full.memory as Record<string, unknown>).state, 'valid');
  const memory = full.memory as {
    state: string;
    metadata: Array<{ path: string; status: string }>;
    core: { budget: { status: string }; references: string[] } | null;
  };
  assert.equal(memory.metadata.length, store.documents.length);
  const bodyPaths = new Set(store.documents.map((document) => document.body_path));
  for (const entry of memory.metadata) assert.ok(bodyPaths.has(entry.path));
  assert.ok(memory.core);
  assert.equal(memory.core.references.length, store.core.length);
  assert.ok(['ok', 'soft-limit'].includes(memory.core.budget.status));
  // The reconciled profile dimension is Core-reachable in the global store.
  assert.ok(fixture.globalStore().core.some((entry) => entry.entry_kind === 'profile'));
  const recommendations = full.memoryRecommendations as Array<{
    reference: string;
    reasonCodes: string[];
    status: string | null;
  }>;
  assert.ok(recommendations.length > 0);
  assert.ok(
    recommendations.length <= (full.scan as { maxRecommendations: number }).maxRecommendations,
  );
  const activeReferences = new Set(
    store.documents
      .filter((document) => document.status === 'active')
      .map((document) => bodyReference(document.body_path)),
  );
  for (const recommendation of recommendations) {
    assert.ok(
      activeReferences.has(recommendation.reference),
      'recommendations must point at live active records',
    );
    assert.ok(recommendation.reasonCodes.includes('core-active'));
    assert.equal(recommendation.status, 'active');
  }
  for (const id of ids) {
    const row = store.documents.find((document) => document.memory_id === id);
    assert.ok(row);
    assert.ok(memory.core.references.includes(bodyReference(row.body_path)));
  }

  // Brief bootstrap stays inside the hard output budget and recommendation cap.
  const brief = fixture.json([
    'bootstrap',
    '--project',
    fixture.repo,
    '--detail',
    'brief',
    '--json',
  ]);
  const briefScan = brief.scan as {
    outputBytes: number;
    outputLines: number;
    maxRecommendations: number;
  };
  assert.ok(briefScan.outputBytes <= 32 * 1024);
  assert.ok(briefScan.outputLines <= 400);
  const briefRecommendations = brief.memoryRecommendations as Array<{ reference: string }>;
  assert.ok(briefRecommendations.length <= 8);
  assert.ok(briefRecommendations.length <= briefScan.maxRecommendations);
  for (const recommendation of briefRecommendations) {
    assert.ok(activeReferences.has(recommendation.reference));
  }

  // memory list is the bounded follow-up read and must mirror the DB index.
  const list = fixture.json(['memory', 'list', fixture.repo, '--json']);
  const listed = list.documents as Array<{ path: string; kind: string; status: string }>;
  assert.equal(list.root, fixture.projectRoot());
  assert.equal(listed.length, store.documents.length);
  for (const entry of listed) {
    const row = store.documents.find((document) => document.body_path === entry.path);
    assert.ok(row);
    assert.equal(entry.kind, row.kind);
    assert.equal(entry.status, row.status);
  }
});

test('metadata and recommendation budgets truncate instead of unbounded recall', {
  timeout: 240_000,
}, () => {
  const fixture = createRuntimeFixture();
  const total = 65;
  // Bootstrap recommendations are discovered only from Core-reachable active
  // records, so the budget corpus must be explicitly activated after the
  // proposal-first capture; otherwise no recommendation exists to truncate.
  for (let index = 0; index < total; index += 1) {
    captureActiveInput(
      fixture,
      `这个仓库以后所有变更都先跑定向测试再给结论，补充条款${index}。`,
      `bulk-${index}`,
    );
  }
  const store = fixture.store();
  assert.equal(store.documents.length, total);

  const full = fixture.json(['bootstrap', '--project', fixture.repo, '--detail', 'full', '--json']);
  const memory = full.memory as { state: string; metadata: Array<{ path: string }> };
  const scan = full.scan as {
    discoveredMetadata: number;
    maxMetadata: number;
    discoveredRecommendations: number;
  };
  assert.equal(memory.state, 'valid');
  assert.equal(scan.discoveredMetadata, total);
  // The returned metadata is capped at bootstrapMetadataLimit (64) even though
  // the SQL candidate budget (scan.maxMetadata) is larger; truncation is disclosed.
  assert.equal(memory.metadata.length, 64);
  const reasons = full.reasons as string[];
  assert.ok(
    reasons.some((reason) => reason.includes('Memory metadata truncated')),
    'truncation must be disclosed, never hidden',
  );
  assert.ok(
    reasons.some((reason) =>
      reason.includes(`Recommended reads truncated: ${total} discovered, 32 returned`),
    ),
    'recommendation truncation must be disclosed with the real discovered/returned counts',
  );
  const recommendations = full.memoryRecommendations as Array<{ reference: string }>;
  assert.equal(recommendations.length, 32);
  // Recommendation discovery rides Core's own bounded identity join, not the
  // truncated metadata slice: all 65 active Core-reachable records are discovered,
  // including the 65th record outside the 64-row metadata slice.
  assert.equal(scan.discoveredRecommendations, total);

  const brief = fixture.json([
    'bootstrap',
    '--project',
    fixture.repo,
    '--detail',
    'brief',
    '--json',
  ]);
  const briefRecommendations = brief.memoryRecommendations as Array<{ reference: string }>;
  assert.ok(briefRecommendations.length <= 8);
  assert.equal(
    (brief.scan as { discoveredRecommendations: number }).discoveredRecommendations,
    total,
  );
  assert.ok((brief.scan as { outputBytes: number }).outputBytes <= 32 * 1024);
});

test('unbound checkout content is never recalled even when it holds a managed layout', {
  timeout: 60_000,
}, () => {
  const fixture = createRuntimeFixture();
  captureChatEvent(fixture, constraintText, 'seed');
  const foreign = join(fixture.home, 'foreign-repo');
  mkdirSync(foreign);
  const git = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: foreign, encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  // Plant a real (non-symlink) managed layout without any central binding.
  cpSync(fixture.projectRoot(), join(foreign, '.agent-docs'), { recursive: true });
  const report = fixture.json(['bootstrap', '--project', foreign, '--detail', 'full', '--json']);
  const memory = report.memory as { state: string; metadata: unknown[]; core: unknown };
  assert.equal(memory.state, 'invalid');
  assert.deepEqual(memory.metadata, []);
  assert.equal(memory.core, null);
  assert.deepEqual(report.memoryRecommendations, []);
  const reasons = report.reasons as string[];
  assert.ok(
    reasons.some((reason) =>
      reason.includes('unbound or conflicting checkout content is never read'),
    ),
  );
});
