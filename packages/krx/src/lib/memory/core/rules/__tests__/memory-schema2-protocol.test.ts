import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo } from '../../../../../__tests__/helpers/harness.js';
import {
  baseMetadata,
  doc,
  temporaryRoot,
} from '../../../../../__tests__/helpers/memory-document-fixtures.js';
import { validateTaskDocumentRules } from '../../../../task/task-document-rules.js';
import { canonicalTaskLedgerId, validateTaskLedgerMemory } from '../../../../task/task-ledger.js';
import { validateMemoryRoot } from '../../memory-validation.js';
import { validateMemoryDocumentRules } from '../memory-document-rules.js';

function schema2Identity(): Map<string, unknown> {
  return new Map<string, unknown>([
    ['schemaVersion', 2],
    ['memoryId', 'mem_0123456789abcdef0123456789abcdef'],
  ]);
}

test('Memory roots reject the legacy frontmatter protocol instead of reading it', () => {
  const root = temporaryRoot();
  const path = join(root, 'distilled', 'note.md');
  for (const rootKind of ['project', 'global', 'auto'] as const) {
    const io = capturedIo();
    assert.ok(
      validateMemoryDocumentRules(
        root,
        path,
        doc(baseMetadata(), ''),
        '',
        baseMetadata(),
        io,
        rootKind,
      ) > 0,
      rootKind,
    );
    assert.match(io.errors.join('\n'), /Unsupported memory schema/, rootKind);
  }
});

test('Memory roots accept only the schema 2 identity frontmatter', () => {
  const root = temporaryRoot();
  const path = join(root, 'content', 'project-prj', 'mem_0123456789abcdef0123456789abcdef.md');
  const io = capturedIo();
  assert.equal(
    validateMemoryDocumentRules(
      root,
      path,
      doc(schema2Identity(), 'Narrative.\n'),
      'Narrative.\n',
      schema2Identity(),
      io,
      'project',
    ),
    0,
  );
  assert.deepEqual(io.errors, []);

  // Identity plus any legacy field is still the old protocol: rejected.
  const mixed = capturedIo();
  const mixedMetadata = new Map([...schema2Identity(), ['scope', []]]);
  assert.ok(
    validateMemoryDocumentRules(
      root,
      path,
      doc(mixedMetadata, ''),
      '',
      mixedMetadata,
      mixed,
      'project',
    ) > 0,
  );
  assert.match(mixed.errors.join('\n'), /Unsupported memory schema/);

  // Missing identity is rejected too.
  const missing = capturedIo();
  assert.ok(
    validateMemoryDocumentRules(
      root,
      path,
      doc(new Map([['schemaVersion', 2]]), ''),
      '',
      new Map([['schemaVersion', 2]]),
      missing,
      'project',
    ) > 0,
  );
});

test('root validation rejects a legacy Markdown Memory root fail-closed', () => {
  const root = temporaryRoot();
  mkdirSync(join(root, 'distilled'), { recursive: true });
  writeFileSync(join(root, 'distilled', 'note.md'), doc(baseMetadata(), 'A note.\n'));
  const io = capturedIo();
  assert.throws(
    () => validateMemoryRoot(root, io, { rootKind: 'project', quietSuccess: true }),
    /Memory check failed/,
  );
  assert.match(io.errors.join('\n'), /Unsupported memory schema/);
});

test('the Task work-state protocol keeps its field and ledger validation', () => {
  const root = temporaryRoot();
  const path = join(root, 'distilled', 'note.md');
  const io = capturedIo();
  assert.equal(
    validateTaskDocumentRules(root, path, doc(baseMetadata(), ''), '', baseMetadata(), io),
    0,
  );
  assert.deepEqual(io.errors, []);

  const ledgerMetadata = (taskId: string) =>
    baseMetadata({
      type: 'working-note',
      'memory-kind': 'working',
      tags: ['task-ledger'],
      'source-refs': [`task:${taskId}`],
    });
  const live = join(root, 'working', 'alpha', 'progress.md');
  assert.equal(canonicalTaskLedgerId(root, live, ledgerMetadata('alpha')), 'alpha');
  const ledgerIo = capturedIo();
  assert.equal(validateTaskLedgerMemory(root, live, ledgerMetadata('alpha'), ledgerIo), 0);
  const badLedger = capturedIo();
  assert.ok(
    validateTaskLedgerMemory(
      root,
      join(root, 'working', 'alpha', 'other.md'),
      ledgerMetadata('alpha'),
      badLedger,
    ) > 0,
  );
  // The composed Task rules include the ledger contract.
  const composed = capturedIo();
  assert.ok(
    validateTaskDocumentRules(
      root,
      join(root, 'working', 'alpha', 'other.md'),
      doc(ledgerMetadata('alpha'), ''),
      '',
      ledgerMetadata('alpha'),
      composed,
    ) > 0,
  );
  assert.match(composed.errors.join('\n'), /Task-ledger memory must use its canonical/);
});
