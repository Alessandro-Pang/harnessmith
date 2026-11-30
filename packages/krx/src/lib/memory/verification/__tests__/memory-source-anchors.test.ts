import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { computeSourceAnchors } from '../source-anchors.js';

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), 'krx-anchors-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'export const value = 1;\n');
  return root;
}

test('absolute and file-like refs are issues, never stable reference anchors', () => {
  const root = workspace();
  const invalidRefs = [
    '/etc/passwd',
    'file:/etc/passwd',
    'file://etc/passwd',
    'file:',
    'C:\\Windows\\system32\\config',
    'c:/Windows/system32/config',
    '\\\\server\\share\\secret',
    'C:drive-relative.txt',
  ];
  for (const ref of invalidRefs) {
    const computation = computeSourceAnchors(root, [ref]);
    assert.deepEqual(computation.anchors, [], ref);
    assert.deepEqual(computation.issues, [{ ref, reasonCode: 'source-out-of-bounds' }], ref);
  }
});

test('file: drive-relative and current-drive-root refs are host-independent issues', () => {
  const root = workspace();
  const invalidRefs = [
    'file:C:drive-relative.txt',
    'file:c:drive-relative.txt',
    'file:C:',
    'file:C:\\Windows\\system32\\config',
    'file:c:/Windows/system32/config',
    'file:\\\\server\\share\\secret',
    'file:\\current-drive-root.txt',
    '\\current-drive-root.txt',
    'C:',
    'file:/',
  ];
  for (const ref of invalidRefs) {
    const computation = computeSourceAnchors(root, [ref]);
    assert.deepEqual(computation.anchors, [], ref);
    assert.deepEqual(computation.issues, [{ ref, reasonCode: 'source-out-of-bounds' }], ref);
  }
});

test('drive-relative file: refs never verify even when a matching filename exists', () => {
  const root = workspace();
  writeFileSync(join(root, 'C:drive-relative.txt'), 'content\n');
  writeFileSync(join(root, '\\current-drive-root.txt'), 'content\n');
  for (const ref of ['file:C:drive-relative.txt', 'file:\\current-drive-root.txt']) {
    const computation = computeSourceAnchors(root, [ref]);
    assert.deepEqual(computation.anchors, [], ref);
    assert.deepEqual(computation.issues, [{ ref, reasonCode: 'source-out-of-bounds' }], ref);
  }
});

test('illegal file-like refs stay issues even without a workspace', () => {
  const computation = computeSourceAnchors(null, ['/etc/passwd', 'file:/etc/passwd']);
  assert.deepEqual(computation.anchors, []);
  assert.equal(computation.issues.length, 2);
  assert.ok(computation.issues.every((issue) => issue.reasonCode === 'source-out-of-bounds'));
});

test('legitimate non-file pointers keep stable reference anchors', () => {
  const root = workspace();
  const refs = [
    'commit:0123456789abcdef',
    'task:review-current-change',
    'session:01a0528b',
    'https://example.com/doc',
    'memory:distilled/note',
    '<placeholder>',
  ];
  const computation = computeSourceAnchors(root, refs);
  assert.deepEqual(computation.issues, []);
  assert.equal(computation.anchors.length, refs.length);
  assert.ok(computation.anchors.every((anchor) => anchor.kind === 'reference'));
});

test('relative workspace files are observed with their current content digest', () => {
  const root = workspace();
  const computation = computeSourceAnchors(root, ['src/a.ts', 'file:src/a.ts']);
  assert.deepEqual(computation.issues, []);
  assert.equal(computation.anchors.length, 2);
  assert.ok(computation.anchors.every((anchor) => anchor.kind === 'file'));
  const digests = computation.anchors.map((anchor) => anchor.observedDigest);
  assert.equal(digests[0], digests[1]);
  assert.match(digests[0] ?? '', /^sha256:[a-f0-9]{64}$/);
});

test('path traversal refs remain out-of-bounds issues', () => {
  const root = workspace();
  const computation = computeSourceAnchors(root, ['../outside.ts', 'file:../outside.ts']);
  assert.deepEqual(computation.anchors, []);
  assert.deepEqual(
    computation.issues.map((issue) => issue.reasonCode),
    ['source-out-of-bounds', 'source-out-of-bounds'],
  );
});
