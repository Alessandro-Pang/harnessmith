import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo, elementAt } from '../../../__tests__/helpers/harness.js';
import { storageFixture, testDocument } from '../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../cli.js';
import { withStorageTransaction } from '../../../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../../lib/memory/storage/write/write-validated.js';

test('Harness CLI exposes typed proposal-only memory promotion JSON', () => {
  const fixture = storageFixture();
  const { runtime, projectRoot: project } = fixture;
  execFileSync('git', ['-C', project, 'init', '-q']);
  const input = testDocument(fixture.namespace, {
    type: 'finding',
    kind: 'distilled',
    status: 'active',
    title: 'Finding',
    summary: 'Expensive finding',
    sourceRefs: ['docs/source.md', 'owner:test-owner'],
  });
  withStorageTransaction(runtime, project, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  const memoryId = input.metadata.memoryId;
  const output = capturedIo();

  assert.equal(
    runCli(
      [
        'memory',
        'promote',
        project,
        memoryId,
        '--target',
        'docs/finding.md',
        '--artifact-type',
        'docs',
        '--owner',
        'docs-owner',
        '--reason',
        'Promote the finding into maintained documentation.',
        '--verifier',
        'pnpm run check:docs',
        '--json',
      ],
      { runtime, io: output },
    ),
    0,
  );
  const proposal = JSON.parse(elementAt(output.logs, 0));
  assert.equal(proposal.version, 2);
  assert.equal(proposal.mode, 'proposal-only');
  assert.equal(proposal.target.artifactType, 'docs');
  assert.equal(proposal.target.owner, 'docs-owner');
  assert.deepEqual(proposal.unmetConditions, ['formal-write-authorization-required']);
  assert.equal(existsSync(join(project, 'docs', 'finding.md')), false);
});
