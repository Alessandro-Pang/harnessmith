import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { capturedIo } from '../../../__tests__/helpers/harness.js';
import { storageFixture, testDocument } from '../../../__tests__/helpers/memory-storage.js';
import { withStorageTransaction } from '../../../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../../lib/memory/storage/write/write-validated.js';
import { memoryPromotionProposal } from '../memory-promotion.js';

function seedCentralFinding(fixture: ReturnType<typeof storageFixture>): string {
  const input = testDocument(fixture.namespace, {
    type: 'finding',
    kind: 'distilled',
    status: 'active',
    title: 'Central finding',
    summary: 'Central finding memory',
    sourceRefs: ['docs/source.md', 'owner:test-owner'],
  });
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  return input.metadata.memoryId;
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
  const fixture = storageFixture();
  const { runtime, projectRoot } = fixture;
  const memoryId = seedCentralFinding(fixture);
  mkdirSync(join(projectRoot, 'docs'), { recursive: true });
  writeFileSync(join(projectRoot, 'docs', 'source.md'), 'Source evidence.\n');
  const io = capturedIo();
  const proposal = memoryPromotionProposal(runtime, projectRoot, memoryId, promotionOptions(), io);
  expect(proposal.mode).toBe('proposal-only');
  expect(proposal.target.path).toBe(join(projectRoot, 'docs', 'finding.md'));
  expect(proposal.target.reference).toBe('docs/finding.md');
  expect(proposal.sourceOfTruth).toBe(false);
  expect(existsSync(join(projectRoot, 'docs', 'finding.md'))).toBe(false);
  expect(io.logs.length).toBe(1);
});

test('promotion rejects global scope and targets outside the checkout', () => {
  const fixture = storageFixture();
  const { runtime, projectRoot } = fixture;
  const memoryId = seedCentralFinding(fixture);
  expect(() =>
    memoryPromotionProposal(runtime, 'global', memoryId, promotionOptions(), capturedIo()),
  ).toThrow(/project memory scope/i);
  expect(() =>
    memoryPromotionProposal(
      runtime,
      projectRoot,
      memoryId,
      promotionOptions('../outside.md'),
      capturedIo(),
    ),
  ).toThrow(/authoritative project path/i);
  expect(existsSync(join(projectRoot, 'docs', 'finding.md'))).toBe(false);
});
