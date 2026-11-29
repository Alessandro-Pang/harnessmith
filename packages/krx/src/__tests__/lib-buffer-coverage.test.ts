import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { validateInstructionPath } from '../lib/filesystem/instruction-path.js';
import { validateMemoryPreflight } from '../lib/memory/core/memory-preflight.js';
import { readCurationSelectionFile } from '../lib/memory/curation/memory-curation-selection.js';
import { evaluateCaptureEligibility } from '../lib/memory/input/memory-capture-eligibility.js';

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'krx-buffer-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function note(title: string, body: string, extra: string[] = []): string {
  return [
    '---',
    `title: "${title}"`,
    `description: "${title} description"`,
    'type: decision',
    'memory-kind: distilled',
    'status: active',
    'owners: [test-owner]',
    'created: "2026-11-29"',
    'updated: "2026-11-29"',
    'project: project',
    'tags: [test]',
    'scope: []',
    'source-refs: []',
    'source-of-truth: false',
    'schema-version: 1',
    ...extra,
    '---',
    body,
    '',
  ].join('\n');
}

test('memory preflight tolerates exclusively repairable reference and handoff diagnostics', () => {
  const root = tempRoot();
  mkdirSync(join(root, 'distilled'), { recursive: true });
  writeFileSync(join(root, 'distilled', 'Case.md'), note('Case', 'A note.\n'));
  writeFileSync(
    join(root, 'distilled', 'ref.md'),
    note('Ref', 'See memory:distilled/case for context.\n'),
  );
  assert.throws(() => validateMemoryPreflight(root, 'project'), /Memory preflight failed/);
  assert.doesNotThrow(() =>
    validateMemoryPreflight(root, 'project', { allowNonCanonicalReferences: true }),
  );

  const handoffRoot = tempRoot();
  mkdirSync(join(handoffRoot, 'sessions', '2026', '11', '29'), { recursive: true });
  const handoff = [
    '---',
    'title: "Handoff snapshot"',
    'description: "Handoff snapshot description"',
    'type: session-handoff',
    'memory-kind: episode',
    'status: active',
    'owners: [test-owner]',
    'created: "2026-11-29"',
    'updated: "2026-11-29"',
    'project: project',
    'tags: [handoff]',
    'scope: []',
    'source-refs: []',
    'source-of-truth: false',
    'schema-version: 1',
    'snapshot-mode: replace',
    'session-id: valid-base',
    'session-queryable: false',
    'checkpoint-reason: manual',
    'document-purpose: "Handoff snapshot"',
    'document-purpose-schema-version: 1',
    '---',
    '# 当前目标',
    '',
    'Continue.',
    '',
    '# 已完成',
    '',
    'Setup.',
    '',
    '# 下一步',
    '',
    'Next.',
    '',
  ].join('\n');
  writeFileSync(join(handoffRoot, 'sessions', '2026', '11', '29', 'valid-base.md'), handoff);
  assert.throws(() => validateMemoryPreflight(handoffRoot, 'project'), /Memory preflight failed/);
  assert.doesNotThrow(() =>
    validateMemoryPreflight(handoffRoot, 'project', { allowHandoffIdentityDiagnostics: true }),
  );
});

const eligibilityBase = {
  evaluation: 'complete' as const,
  candidateKind: 'input' as const,
  retention: 'durable' as const,
  taskReadOnly: false,
  highValue: true,
  rootInitialized: true,
  typedWriter: 'capture-input' as const,
  authorized: true,
  source: 'verified' as const,
  containsSecret: false,
  sensitiveData: 'none' as const,
  cheaplyRecoverable: false,
  oneShotAuthorization: false,
  authoritativeDuplicate: false,
  existingMatch: 'none' as const,
};

test('capture eligibility rejects invalid enum fields and evaluates not-run', () => {
  assert.equal(evaluateCaptureEligibility(eligibilityBase).status, 'proposed');
  assert.throws(
    () => evaluateCaptureEligibility({ ...eligibilityBase, candidateKind: 'bogus' as never }),
    /Invalid capture candidateKind/,
  );
  assert.throws(
    () => evaluateCaptureEligibility({ ...eligibilityBase, source: 'bogus' as never }),
    /Invalid capture source/,
  );
  assert.equal(
    evaluateCaptureEligibility({ ...eligibilityBase, evaluation: 'not-run' }).reasonCode,
    'evaluation-not-run',
  );
});

test('curation selection files parse valid selections and reject malformed ones', () => {
  const root = tempRoot();
  const path = join(root, 'selection.json');
  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      selections: [{ proposalId: 'sha256:abc', replacement: 'memory:distilled/x' }],
    }),
  );
  const selections = readCurationSelectionFile(path);
  assert.equal(selections.length, 1);
  assert.equal(selections[0]?.proposalId, 'sha256:abc');

  writeFileSync(path, '{broken');
  assert.throws(() => readCurationSelectionFile(path), /invalid JSON/);
  writeFileSync(path, JSON.stringify({ version: 2, selections: [] }));
  assert.throws(() => readCurationSelectionFile(path), /version 1 and a selections array/);
  writeFileSync(path, JSON.stringify({ version: 1, selections: [], extra: 1 }));
  assert.throws(() => readCurationSelectionFile(path), /unknown key/);
  writeFileSync(path, JSON.stringify({ version: 1, selections: [{}] }));
  assert.throws(() => readCurationSelectionFile(path), /must contain a proposalId/);
  writeFileSync(path, JSON.stringify({ version: 1, selections: [{ proposalId: 'p', extra: 1 }] }));
  assert.throws(() => readCurationSelectionFile(path), /unknown key/);
  writeFileSync(
    path,
    JSON.stringify({ version: 1, selections: [{ proposalId: 'p', replacement: 42 }] }),
  );
  assert.throws(() => readCurationSelectionFile(path), /replacement must be string/);
  writeFileSync(
    path,
    JSON.stringify({ version: 1, selections: [{ proposalId: 'p', promotion: 'x' }] }),
  );
  assert.throws(() => readCurationSelectionFile(path), /promotion must be an object/);
});

test.skipIf(process.platform === 'win32')(
  'instruction path validation rejects escapes, symlinks and unreadable components',
  () => {
    const root = tempRoot();
    assert.deepEqual(validateInstructionPath(root, join(root, 'AGENTS.md')), { valid: true });
    assert.equal(validateInstructionPath(root, 'relative').valid, false);
    assert.equal(validateInstructionPath('relative', join(root, 'x')).valid, false);
    assert.match(
      (validateInstructionPath(root, join(root, '..', 'escape')) as { reason: string }).reason,
      /escapes the managed home/,
    );
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'sub', 'target.md'), 'x');
    chmodSync(join(root, 'sub'), 0o000);
    try {
      const blocked = validateInstructionPath(root, join(root, 'sub', 'target.md'));
      assert.equal(blocked.valid, false);
      assert.match((blocked as { reason: string }).reason, /cannot be inspected/);
    } finally {
      chmodSync(join(root, 'sub'), 0o700);
    }
  },
);
