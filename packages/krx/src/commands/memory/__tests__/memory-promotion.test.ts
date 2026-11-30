import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo } from '../../../__tests__/helpers/harness.js';
import { storageFixture, testDocument } from '../../../__tests__/helpers/memory-storage.js';
import { assertPromotionTargetType } from '../../../lib/memory/finding/memory-promotion-contract.js';
import { withStorageTransaction } from '../../../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../../lib/memory/storage/write/write-validated.js';
import { memoryPromotionProposal } from '../memory-promotion.js';

function seedFinding(
  fixture: ReturnType<typeof storageFixture>,
  overrides: Parameters<typeof testDocument>[1] = {},
  body = '# 结论\n\nStable finding.\n\n# 证据\n\n- Reproduced by the focused fixture.\n',
): string {
  const input = testDocument(
    fixture.namespace,
    {
      type: 'finding',
      kind: 'distilled',
      status: 'active',
      title: 'Finding',
      summary: 'Expensive finding',
      sourceRefs: ['docs/source.md', 'owner:test-owner'],
      ...overrides,
    },
    body,
  );
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  return input.metadata.memoryId;
}

function options(target = 'docs/finding.md') {
  return {
    target,
    artifactType: 'docs' as const,
    owner: 'docs-owner',
    reason: 'The finding should become a team-maintained contract.',
    verifier: 'pnpm run check:docs',
  };
}

test('memory promotion produces a proposal without writing authoritative docs', () => {
  const fixture = storageFixture();
  const { runtime, projectRoot: project } = fixture;
  execFileSync('git', ['-C', project, 'init', '-q']);
  const memoryId = seedFinding(fixture);
  mkdirSync(join(project, 'docs'), { recursive: true });
  writeFileSync(join(project, 'docs', 'source.md'), 'Source evidence.\n');
  const target = join(project, 'docs', 'finding.md');

  const proposal = memoryPromotionProposal(runtime, project, memoryId, options(), capturedIo());

  assert.equal(proposal.version, 2);
  assert.equal(proposal.mode, 'proposal-only');
  assert.deepEqual(proposal.target, {
    path: target,
    reference: 'docs/finding.md',
    artifactType: 'docs',
    owner: 'docs-owner',
    exists: false,
    dirty: false,
  });
  assert.equal(proposal.reason, 'The finding should become a team-maintained contract.');
  assert.deepEqual(proposal.evidence, {
    items: ['Reproduced by the focused fixture.'],
    sourceRefs: ['docs/source.md'],
  });
  assert.equal(proposal.verification.command, 'pnpm run check:docs');
  assert.equal(proposal.verification.status, 'required');
  assert.equal(proposal.authorization.formalWrite, 'not-authorized-by-proposal');
  assert.equal(proposal.source.freshness, 'current');
  assert.deepEqual(proposal.source.owners, ['test-owner']);
  assert.deepEqual(proposal.unmetConditions, ['formal-write-authorization-required']);
  assert.equal(proposal.supersedeCandidate, null);
  assert.equal(proposal.sourceOfTruth, false);
  assert.equal(existsSync(target), false);
  assert.throws(
    () =>
      memoryPromotionProposal(
        runtime,
        project,
        memoryId,
        options('../outside-memory.md'),
        capturedIo(),
      ),
    /authoritative project path/,
  );
  assert.throws(
    () =>
      memoryPromotionProposal(
        runtime,
        project,
        memoryId,
        { ...options('packages/cli/src/runtime.ts'), reason: 'Mislabeled target.' },
        capturedIo(),
      ),
    /artifact type.*target/i,
  );

  writeFileSync(target, '# Finding\n\nAdopted contract.\n');
  execFileSync('git', ['-C', project, 'add', 'docs/finding.md']);
  const adopted = memoryPromotionProposal(
    runtime,
    project,
    memoryId,
    {
      ...options(),
      reason: 'The finding is now carried by the formal document.',
      adoptionEvidence: ['docs/finding.md#finding'],
    },
    capturedIo(),
  );
  assert.equal(adopted.target.dirty, true);
  assert.deepEqual(adopted.unmetConditions, [
    'formal-write-authorization-required',
    'target-dirty',
  ]);
  assert.deepEqual(adopted.supersedeCandidate, {
    status: 'candidate',
    memory: `memory:${memoryId}`,
    authoritativeTarget: 'docs/finding.md',
    evidence: ['docs/finding.md#finding'],
    requiredLifecycle: 'owner-confirmed-typed-supersede',
  });

  const artifactTargets = [
    ['adr', 'docs/adr/0001-purpose.md'],
    ['docs', 'docs/purpose.md'],
    ['tests', 'packages/cli/src/__tests__/purpose.test.ts'],
    ['schema', 'schemas/purpose.schema.json'],
    ['lint', 'biome.json'],
    ['ci', '.github/workflows/ci.yml'],
  ] as const;
  for (const [artifactType, artifactTarget] of artifactTargets) {
    assert.doesNotThrow(() => assertPromotionTargetType(artifactType, artifactTarget));
  }

  const schema = JSON.parse(
    readFileSync(
      join(
        process.cwd(),
        'template',
        'skills',
        'krx-harness',
        'assets',
        'schemas',
        'memory-promotion.schema.json',
      ),
      'utf8',
    ),
  );
  assert.equal(schema.$id, proposal.schema);
  assert.deepEqual(schema.properties.target.properties.artifactType.enum, [
    'adr',
    'docs',
    'tests',
    'schema',
    'lint',
    'ci',
  ]);
});

test('promotion gates stale, unsourced and unowned documents with unmet conditions', () => {
  const fixture = storageFixture();
  const { runtime, projectRoot: project } = fixture;
  execFileSync('git', ['-C', project, 'init', '-q']);
  const memoryId = seedFinding(
    fixture,
    { status: 'superseded', sourceRefs: [] },
    '# 结论\n\nStale finding without evidence.\n',
  );
  const proposal = memoryPromotionProposal(runtime, project, memoryId, options(), capturedIo());
  assert.ok(proposal.unmetConditions.includes('source-stale'));
  assert.ok(proposal.unmetConditions.includes('source-evidence-required'));
  assert.ok(proposal.unmetConditions.includes('source-owner-required'));
  assert.equal(proposal.source.freshness, 'stale');
});
