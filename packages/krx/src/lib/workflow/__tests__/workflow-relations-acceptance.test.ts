import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo } from '../../../__tests__/helpers/harness.js';
import { storageFixture, testDocument } from '../../../__tests__/helpers/memory-storage.js';
import { bindVerifier } from '../../../__tests__/helpers/task-project.js';
import { initTask } from '../../../commands/task/task.js';
import { verifyAcceptance } from '../../../commands/task/task-verification.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../memory/storage/write/write-validated.js';
import { assertAcceptanceEvidenceRole } from '../workflow-relations.js';

test('a Handoff recovery snapshot cannot satisfy file acceptance evidence', () => {
  const fixture = storageFixture();
  const { runtime, projectRoot: project, memoryRoot } = fixture;
  execFileSync('git', ['-C', project, 'init', '-q']);
  const task = initTask(
    runtime,
    { project, id: 'handoff-evidence', objective: 'Reject recovery state', acceptance: ['Proof'] },
    capturedIo(),
  );
  const input = testDocument(fixture.namespace, {
    type: 'handoff',
    kind: 'episode',
    status: 'active',
    title: 'Handoff evidence',
  });
  withStorageTransaction(runtime, project, ({ root, db, now }) =>
    writeValidatedDocument(root, db, input, { now }),
  );
  const handoff = join(memoryRoot, input.metadata.bodyPath);

  assert.throws(
    () => assertAcceptanceEvidenceRole(runtime, project, handoff, memoryRoot),
    /handoff.*recovery.*acceptance evidence/i,
  );
  bindVerifier(runtime, project, task.id, { kind: 'file', file: handoff });
  assert.throws(
    () =>
      verifyAcceptance(
        { project, id: task.id, criterion: 'criterion-1', type: 'file', file: handoff },
        capturedIo(),
        runtime,
      ),
    /handoff.*recovery.*acceptance evidence/i,
  );
});
