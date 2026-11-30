import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo } from '../../../../__tests__/helpers/harness.js';
import {
  baseMetadata,
  doc,
  temporaryRoot,
} from '../../../../__tests__/helpers/memory-document-fixtures.js';
import { taskValidationHooks } from '../../../task/task-validation-hooks.js';
import {
  validateTaskPreflight,
  validateTaskWorkState,
  writeTaskValidated,
} from '../../../task/task-work-state.js';
import { validateMemoryPreflight } from '../memory-preflight.js';
import { validateMemoryRoot } from '../memory-validation.js';
import { writeValidated } from '../memory-write.js';
import { validateMemoryDocumentRules } from '../rules/memory-document-rules.js';

function write(root: string, relativePath: string, content: string): string {
  const path = join(root, relativePath);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
  return path;
}

test('a task root without Task owner hooks fails closed at every Memory engine entry', () => {
  const root = temporaryRoot();
  write(root, 'distilled/note.md', doc(baseMetadata(), 'A note.\n'));

  const documentIo = capturedIo();
  assert.ok(
    validateMemoryDocumentRules(
      root,
      join(root, 'distilled', 'note.md'),
      doc(baseMetadata(), ''),
      '',
      baseMetadata(),
      documentIo,
      'task',
    ) > 0,
  );
  assert.match(documentIo.errors.join('\n'), /Task owner validation hooks/);

  const rootIo = capturedIo();
  assert.throws(
    () => validateMemoryRoot(root, rootIo, { rootKind: 'task', quietSuccess: true }),
    /Memory check failed/,
  );
  assert.match(rootIo.errors.join('\n'), /Task owner validation hooks/);

  assert.throws(() => validateMemoryPreflight(root, 'task'), /Memory preflight failed/);

  // A hook-less task write must roll back instead of silently committing.
  const candidate = join(root, 'distilled', 'candidate.md');
  assert.throws(
    () =>
      writeValidated(
        root,
        [{ path: candidate, content: doc(baseMetadata(), 'Candidate.\n') }],
        capturedIo(),
        { rootKind: 'task' },
      ),
    /Memory check failed/,
  );
  assert.equal(existsSync(candidate), false);
});

test('Task owner hooks keep the Task work-state protocol inside the Memory engine', () => {
  const root = temporaryRoot();
  write(root, 'distilled/note.md', doc(baseMetadata(), 'A note.\n'));
  const io = capturedIo();
  validateMemoryRoot(root, io, {
    rootKind: 'task',
    quietSuccess: true,
    taskHooks: taskValidationHooks,
  });
  assert.deepEqual(io.errors, []);

  // The hooks are not a rubber stamp: invalid Task protocol fields still fail.
  const invalid = temporaryRoot();
  write(invalid, 'distilled/bad.md', doc(baseMetadata({ 'memory-kind': 'bogus' }), 'Bad.\n'));
  const invalidIo = capturedIo();
  assert.throws(
    () =>
      validateMemoryRoot(invalid, invalidIo, {
        rootKind: 'task',
        quietSuccess: true,
        taskHooks: taskValidationHooks,
      }),
    /Memory check failed/,
  );
  assert.match(invalidIo.errors.join('\n'), /Invalid memory kind/);
});

test('Task work-state wrappers wire the Task owner hooks end to end', () => {
  const root = temporaryRoot();
  write(root, 'distilled/note.md', doc(baseMetadata(), 'A note.\n'));

  assert.doesNotThrow(() => validateTaskPreflight(root));
  const checkIo = capturedIo();
  validateTaskWorkState(root, checkIo, { quietSuccess: true });
  assert.deepEqual(checkIo.errors, []);

  const candidate = join(root, 'distilled', 'written.md');
  writeTaskValidated(
    root,
    [{ path: candidate, content: doc(baseMetadata(), 'Written.\n') }],
    capturedIo(),
  );
  assert.equal(existsSync(candidate), true);
  assert.doesNotThrow(() => validateTaskPreflight(root));

  // Broken Task protocol content is rejected and rolled back by the wrapper.
  const broken = join(root, 'distilled', 'broken.md');
  assert.throws(
    () =>
      writeTaskValidated(
        root,
        [{ path: broken, content: 'no frontmatter at all\n' }],
        capturedIo(),
      ),
    /Memory check failed/,
  );
  assert.equal(existsSync(broken), false);
  // Rollback restored the prior valid state; the root passes preflight again.
  assert.doesNotThrow(() => validateTaskPreflight(root));
});
