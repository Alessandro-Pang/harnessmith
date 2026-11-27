import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { memoryPromotionProposal } from '../commands/memory/memory-promotion.js';
import { initializeCentralStore } from '../lib/memory/central-store.js';
import { findingDigest } from '../lib/memory/memory-finding.js';
import { resolveProjectMemoryContext } from '../lib/memory/project-memory-context.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import {
  applyProjectMemoryMigration,
  planProjectMemoryMigration,
} from '../lib/project/project-memory-migration.js';
import { capturedIo, harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function findingDocument(): string {
  return [
    '---',
    'title: Central finding',
    'description: Central finding memory',
    'type: analytical-finding',
    'memory-kind: distilled',
    'status: active',
    'owners: [test-owner]',
    'created: 2026-11-22',
    'updated: 2026-11-22',
    'project: checkout',
    'tags: [test]',
    'scope: []',
    'source-refs: [docs/source.md]',
    'source-of-truth: false',
    'schema-version: 1',
    'finding-schema-version: 2',
    'finding-kind: analysis',
    'fact-class: settled-fact',
    `finding-digest: sha256:${findingDigest('analysis', 'Stable central finding.')}`,
    'retention: durable',
    '---',
    '',
    '# 结论',
    '',
    'Stable central finding.',
    '',
    '# 理由',
    '',
    'The behavior is stable and reusable.',
    '',
    '# 应用',
    '',
    'Maintain the contract in project documentation.',
    '',
    '# 证据',
    '',
    '- Reproduced by the focused fixture.',
    '',
  ].join('\n');
}

function centralFixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-promotion-central-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  initializeProjectMemory(runtime, projectRoot);
  initializeCentralStore(runtime);
  const migration = planProjectMemoryMigration(runtime, projectRoot);
  applyProjectMemoryMigration(runtime, projectRoot, migration.proposalId);
  const memoryRoot = resolveProjectMemoryContext(runtime, projectRoot).memoryRoot;
  mkdirSync(join(memoryRoot, 'distilled'), { recursive: true });
  writeFileSync(join(memoryRoot, 'distilled', 'finding.md'), findingDocument());
  mkdirSync(join(projectRoot, 'docs'), { recursive: true });
  writeFileSync(join(projectRoot, 'docs', 'source.md'), 'Source evidence.\n');
  return { root, runtime, projectRoot, memoryRoot };
}

function promotionOptions(target = 'docs/finding.md') {
  return {
    target,
    artifactType: 'docs' as const,
    owner: 'docs-owner',
    reason: 'The central finding should become a team-maintained contract.',
    verifier: 'pnpm run check:docs',
  };
}

test('a central durable finding promotes into the checkout project scope', () => {
  const { runtime, projectRoot } = centralFixture();
  const io = capturedIo();
  const proposal = memoryPromotionProposal(
    runtime,
    projectRoot,
    'distilled/finding',
    promotionOptions(),
    io,
  );
  expect(proposal.mode).toBe('proposal-only');
  expect(proposal.target.path).toBe(join(projectRoot, 'docs', 'finding.md'));
  expect(proposal.target.reference).toBe('docs/finding.md');
  expect(proposal.sourceOfTruth).toBe(false);
  expect(existsSync(join(projectRoot, 'docs', 'finding.md'))).toBe(false);
  expect(io.logs.length).toBe(1);
});

test('promotion rejects global scope and conflicting central contexts', () => {
  const { root, runtime, projectRoot } = centralFixture();
  expect(() =>
    memoryPromotionProposal(runtime, 'global', 'profile', promotionOptions(), capturedIo()),
  ).toThrow(/project memory scope/i);

  rmSync(join(runtime.harnessHome, 'project-memory', '.harnessmith-store.json'), { force: true });
  expect(() =>
    memoryPromotionProposal(
      runtime,
      projectRoot,
      'distilled/finding',
      promotionOptions(),
      capturedIo(),
    ),
  ).toThrow(/conflict|scope/i);
  expect(existsSync(join(root, 'checkout', 'docs', 'finding.md'))).toBe(false);
});

test('central promotion still rejects targets outside the checkout', () => {
  const { runtime, projectRoot } = centralFixture();
  expect(() =>
    memoryPromotionProposal(
      runtime,
      projectRoot,
      'distilled/finding',
      promotionOptions('../outside.md'),
      capturedIo(),
    ),
  ).toThrow(/authoritative project path/i);
});
