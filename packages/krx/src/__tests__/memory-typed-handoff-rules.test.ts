import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'vitest';
import { validateTypedHandoff } from '../lib/memory/core/memory-handoff-document-rules.js';
import {
  type HandoffGenerationState,
  recordTypedHandoffGeneration,
  validateHandoffGenerations,
} from '../lib/memory/core/memory-handoff-generation-rules.js';
import { handoffIdentityFromMetadata } from '../lib/memory/core/memory-handoff-identity.js';
import { generatedHandoffSessionId } from '../lib/memory/handoff/handoff-identity.js';
import { capturedIo } from './helpers/harness.js';

const root = join('/tmp', 'krx-rules-fixture');

const handoffBody = [
  '# 当前目标',
  '',
  'Continue the coverage work.',
  '',
  '# 已完成',
  '',
  'Maintenance tests landed.',
  '',
  '# 下一步',
  '',
  'Cover the document rule chain.',
  '',
].join('\n');

function handoffMetadata(overrides: Record<string, unknown> = {}): Map<string, unknown> {
  return new Map<string, unknown>([
    ['snapshot-mode', 'replace'],
    ['type', 'session-handoff'],
    ['memory-kind', 'episode'],
    ['session-id', 'handoff-base'],
    ['session-base', 'handoff-base'],
    ['handoff-generation', 1],
    ['session-queryable', false],
    ['checkpoint-reason', 'manual'],
    ['status', 'active'],
    ...Object.entries(overrides),
  ]);
}

function handoffPath(session: string): string {
  return join(root, 'sessions', '2026', '11', '29', `${session}.md`);
}

test('a canonical live handoff passes and identity or path drift is reported', () => {
  const io = capturedIo();
  assert.equal(
    validateTypedHandoff(root, handoffPath('handoff-base'), handoffBody, handoffMetadata(), io),
    0,
  );
  assert.deepEqual(io.errors, []);

  const cases: Array<[Record<string, unknown>, string | undefined, RegExp]> = [
    [{ type: 'note' }, undefined, /type and memory-kind/],
    [{ 'memory-kind': 'working' }, undefined, /type and memory-kind/],
    [{ 'fact-class': 'settled-fact' }, undefined, /fact-class/],
    [{ 'fact-class': 'recovery-state' }, undefined, /expiry-policy/],
    [{ 'session-id': 'con' }, undefined, /session-id/],
    [{ 'session-id': 42 }, undefined, /session-id/],
    [{ 'session-base': undefined }, undefined, /generation identity/],
    [{ 'handoff-generation': 'two' }, undefined, /generation identity/],
    [{ 'handoff-generation': 2 }, undefined, /generation identity/],
    [{ 'session-queryable': true }, undefined, /session-queryable/],
    [{ 'checkpoint-reason': 'bogus' }, undefined, /checkpoint-reason/],
    [{ status: 'bogus' }, undefined, /status/],
    [{}, join(root, 'distilled', 'handoff-base.md'), /canonical path/],
    [{ status: 'archived' }, undefined, /canonical path/],
  ];
  for (const [overrides, path, pattern] of cases) {
    const negative = capturedIo();
    const failures = validateTypedHandoff(
      root,
      path ?? handoffPath('handoff-base'),
      handoffBody,
      handoffMetadata(overrides),
      negative,
    );
    assert.ok(failures > 0, JSON.stringify(overrides));
    assert.match(negative.errors.join('\n'), pattern);
  }

  // Non-replace snapshots are outside the typed handoff contract.
  const plain = capturedIo();
  assert.equal(
    validateTypedHandoff(
      root,
      handoffPath('handoff-base'),
      handoffBody,
      new Map([['snapshot-mode', 'append']]),
      plain,
    ),
    0,
  );
});

test('archived handoffs must live under the canonical archive month', () => {
  const archived = join(
    root,
    '_archive',
    '2026',
    '11',
    'sessions',
    '2026',
    '11',
    '29',
    'handoff-base.md',
  );
  const io = capturedIo();
  assert.equal(
    validateTypedHandoff(root, archived, handoffBody, handoffMetadata({ status: 'archived' }), io),
    0,
  );
  const invalidMonth = join(
    root,
    '_archive',
    '2026',
    '13',
    'sessions',
    '2026',
    '11',
    '29',
    'handoff-base.md',
  );
  const negative = capturedIo();
  assert.ok(
    validateTypedHandoff(
      root,
      invalidMonth,
      handoffBody,
      handoffMetadata({ status: 'archived' }),
      negative,
    ) > 0,
  );
  assert.match(negative.errors.join('\n'), /canonical path/);
});

test('handoff sections enforce canonical headings, order and non-empty content', () => {
  const outOfOrder = [
    '# 当前目标',
    '',
    'Goal.',
    '',
    '# 下一步',
    '',
    'Next.',
    '',
    '# 已完成',
    '',
    'Done.',
    '',
  ].join('\n');
  const cases: Array<[string, RegExp]> = [
    [handoffBody.replace('# 当前目标', '#  当前目标'), /当前目标 canonical/],
    [handoffBody.replace('# 已完成\n\nMaintenance tests landed.\n\n', ''), /已完成/],
    [handoffBody.replace('Continue the coverage work.', ''), /当前目标 content/],
    [outOfOrder, /order/],
    [`${handoffBody}\n# 下一步\n\nDuplicate.\n`, /下一步/],
    [`${handoffBody}\n# 关键决策\n\n\n`, /关键决策 content/],
  ];
  for (const [body, pattern] of cases) {
    const io = capturedIo();
    const failures = validateTypedHandoff(
      root,
      handoffPath('handoff-base'),
      body,
      handoffMetadata(),
      io,
    );
    assert.ok(failures > 0, body);
    assert.match(io.errors.join('\n'), pattern);
  }
});

test('handoff identity reader rejects missing or mismatched generation identity', () => {
  assert.deepEqual(handoffIdentityFromMetadata(handoffMetadata()), {
    sessionBase: 'handoff-base',
    generation: 1,
    sessionId: 'handoff-base',
  });
  const generation2 = handoffMetadata({
    'session-id': generatedHandoffSessionId('handoff-base', 2),
    'handoff-generation': 2,
  });
  assert.equal(handoffIdentityFromMetadata(generation2).sessionId, 'handoff-base--g2');
  assert.throws(() => handoffIdentityFromMetadata(new Map()), /session-id is missing/);
  assert.throws(
    () => handoffIdentityFromMetadata(new Map([['session-id', 'handoff-base']])),
    /generation identity is incomplete/,
  );
  assert.throws(
    () => handoffIdentityFromMetadata(handoffMetadata({ 'handoff-generation': 3 })),
    /does not match session-id/,
  );
  assert.throws(
    () => handoffIdentityFromMetadata(handoffMetadata({ 'session-base': 'con' })),
    /Invalid portable session id/,
  );
});

test('generation state records only valid typed handoffs and detects stale active generations', () => {
  const state: HandoffGenerationState = new Map();
  // Non-handoff and invalid-identity documents are ignored by the recorder.
  recordTypedHandoffGeneration(new Map([['type', 'decision']]), 'a.md', state);
  recordTypedHandoffGeneration(handoffMetadata({ 'session-id': 'con' }), 'bad.md', state);
  assert.equal(state.size, 0);

  recordTypedHandoffGeneration(
    handoffMetadata({ status: 'complete' }),
    handoffPath('handoff-base'),
    state,
  );
  recordTypedHandoffGeneration(
    handoffMetadata({
      'session-id': generatedHandoffSessionId('handoff-base', 2),
      'handoff-generation': 2,
    }),
    handoffPath('handoff-base--g2'),
    state,
  );
  const io = capturedIo();
  assert.equal(validateHandoffGenerations(state, io), 0);
  assert.deepEqual(io.errors, []);

  // Two active generations: the older one must not stay active.
  const bothActive: HandoffGenerationState = new Map();
  recordTypedHandoffGeneration(handoffMetadata(), handoffPath('handoff-base'), bothActive);
  recordTypedHandoffGeneration(
    handoffMetadata({
      'session-id': generatedHandoffSessionId('handoff-base', 2),
      'handoff-generation': 2,
    }),
    handoffPath('handoff-base--g2'),
    bothActive,
  );
  const activeIo = capturedIo();
  assert.ok(validateHandoffGenerations(bothActive, activeIo) >= 2);
  assert.match(activeIo.errors.join('\n'), /Multiple active handoff generations/);
  assert.match(activeIo.errors.join('\n'), /older handoff generation remains active/);

  // Duplicate generation numbers are rejected.
  const duplicate: HandoffGenerationState = new Map();
  recordTypedHandoffGeneration(handoffMetadata(), handoffPath('handoff-base'), duplicate);
  recordTypedHandoffGeneration(
    handoffMetadata({ status: 'complete' }),
    join(root, 'sessions', '2026', '11', '28', 'handoff-base.md'),
    duplicate,
  );
  const duplicateIo = capturedIo();
  assert.ok(validateHandoffGenerations(duplicate, duplicateIo) > 0);
  assert.match(duplicateIo.errors.join('\n'), /Duplicate handoff generation 1/);
});
