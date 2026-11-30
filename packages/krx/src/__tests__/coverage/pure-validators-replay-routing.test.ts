import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { prepareManifestEntry } from '../../lib/documentation/docs-routing-manifest.js';
import { assertHostSignalInput } from '../../lib/host/host-signal-input.js';
import { evaluateReplayContract } from '../../lib/replay/replay-contract.js';

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'krx-pure-validators-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const digest = (char: string) => `sha256:${char.repeat(64)}`;

const replayBase = {
  version: 1 as const,
  kind: 'identical-replay' as const,
  signalId: 'host-signal-2',
  previousSignalId: 'host-signal-1',
  payload: { path: '/tmp/checkpoint.json', digest: digest('a') },
  previousPayload: { path: '/tmp/checkpoint.json', digest: digest('a') },
  commandExact: true,
  output: { observed: false },
  persistedState: {
    path: '/project/.agent-docs/sessions/checkpoint.md',
    reference: 'memory:sessions/checkpoint',
    generation: 1,
    previousGeneration: 1,
    beforeDigest: digest('b'),
    afterDigest: digest('b'),
    beforeWorkspaceDigest: digest('c'),
    afterWorkspaceDigest: digest('c'),
  },
  verifier: {
    command: 'node verify.mjs',
    exitCode: 0,
    candidateDigest: digest('d'),
    currentCandidateDigest: digest('d'),
    workspaceDigest: digest('c'),
  },
};

test('replay contract input validation and frozen-attempt decisions', () => {
  assert.equal(evaluateReplayContract(replayBase).decision, 'skip-duplicate');
  assert.throws(
    () => evaluateReplayContract({ ...replayBase, version: 2 as never }),
    /version 1 input/,
  );
  assert.throws(
    () => evaluateReplayContract({ ...replayBase, extra: true } as never),
    /unknown key/,
  );
  assert.throws(
    () => evaluateReplayContract({ ...replayBase, kind: 'bogus' as never }),
    /Invalid replay contract kind/,
  );
  assert.throws(
    () => evaluateReplayContract({ ...replayBase, signalId: 'multi\nline' }),
    /one non-empty line/,
  );
  assert.throws(
    () => evaluateReplayContract({ ...replayBase, payload: { path: '/tmp/x', digest: 'bad' } }),
    /sha256 digest/,
  );
  assert.throws(
    () => evaluateReplayContract({ ...replayBase, previousAttempt: 'bogus' as never }),
    /Invalid replay previousAttempt/,
  );
  assert.throws(
    () =>
      evaluateReplayContract({
        ...replayBase,
        persistedState: { ...replayBase.persistedState, generation: 0 },
      }),
    /positive safe integers/,
  );
  assert.throws(
    () =>
      evaluateReplayContract({ ...replayBase, verifier: { ...replayBase.verifier, exitCode: -1 } }),
    /non-negative integer/,
  );
  assert.throws(
    () => evaluateReplayContract({ ...replayBase, commandExact: 'yes' as never }),
    /must be boolean/,
  );

  const started = evaluateReplayContract({ ...replayBase, previousAttempt: 'started' });
  assert.equal(started.reasonCode, 'incomplete-attempt-frozen');
  const failed = evaluateReplayContract({ ...replayBase, previousAttempt: 'failed' });
  assert.equal(failed.reasonCode, 'failed-attempt-frozen');
  const reused = evaluateReplayContract({ ...replayBase, kind: 'new-mutation' });
  assert.equal(reused.reasonCode, 'new-mutation-reuses-payload');
  const sameSignal = evaluateReplayContract({ ...replayBase, previousSignalId: 'host-signal-2' });
  assert.equal(sameSignal.reasonCode, 'duplicate-signal-state-proven');
});

test('host signal input validation bounds every field', () => {
  const base = {
    event: 'PreCompact',
    payloadText: '{"trigger":"auto"}',
    commandExact: 'krx host signal . --json',
  };
  assert.doesNotThrow(() => assertHostSignalInput(base));
  assert.throws(() => assertHostSignalInput({ ...base, event: '' }), /bounded non-empty line/);
  assert.throws(
    () => assertHostSignalInput({ ...base, event: 'x'.repeat(65) }),
    /bounded non-empty line/,
  );
  assert.throws(
    () => assertHostSignalInput({ ...base, payloadText: '' }),
    /payload must be non-empty/,
  );
  assert.throws(
    () => assertHostSignalInput({ ...base, payloadText: 'x'.repeat(256 * 1024 + 1) }),
    /256 KiB budget/,
  );
  assert.throws(
    () => assertHostSignalInput({ ...base, commandExact: 'multi\nline' }),
    /commandExact must be one non-empty line/,
  );
  assert.throws(() => assertHostSignalInput({ ...base, signalId: 'bad' }), /signal/i);
  assert.throws(
    () => assertHostSignalInput({ ...base, pointers: { task: { id: 42 } } } as never),
    /task pointer requires an id/,
  );
  assert.throws(
    () =>
      assertHostSignalInput({
        ...base,
        pointers: { handoff: { sessionBase: 'ws', handoffGeneration: 0 } },
      }),
    /handoff pointer requires sessionBase and generation/,
  );
  assert.doesNotThrow(() =>
    assertHostSignalInput({
      ...base,
      pointers: { handoff: { sessionBase: 'ws', handoffGeneration: 1 } },
    }),
  );
});

test('manifest entries reject removed fields, invalid aliases and broken ownership', () => {
  const docsRoot = tempRoot();
  const entries: Record<string, never> = { owner: {} as never };
  const base = { path: 'core/execution-loop.md', kind: 'topic', conceptAliases: ['execution'] };
  assert.ok(prepareManifestEntry(docsRoot, entries, 'topic', base as never));

  assert.throws(
    () => prepareManifestEntry(docsRoot, entries, 'x', { ...base, triggers: ['old'] } as never),
    /removed triggers field/,
  );
  assert.throws(
    () => prepareManifestEntry(docsRoot, entries, 'x', { path: 'a.md', kind: 'topic' } as never),
    /invalid conceptAliases/,
  );
  assert.throws(
    () =>
      prepareManifestEntry(docsRoot, entries, 'x', {
        ...base,
        kind: 'playbook',
        actionAliases: ['fix'],
        requiredConceptAliases: ['exec'],
      } as never),
    /invalid requiredConceptAliases/,
  );
  assert.throws(
    () =>
      prepareManifestEntry(docsRoot, entries, 'x', {
        ...base,
        requiredConceptAliases: ['missing'],
      } as never),
    /not present in conceptAliases/,
  );
  assert.throws(
    () => prepareManifestEntry(docsRoot, entries, 'x', { ...base, kind: 'bogus' } as never),
    /no valid kind/,
  );
  assert.throws(
    () => prepareManifestEntry(docsRoot, entries, 'x', { ...base, priority: 1 } as never),
    /removed field priority/,
  );
  assert.throws(
    () => prepareManifestEntry(docsRoot, entries, 'x', { ...base, load: 'bogus' } as never),
    /invalid load/,
  );
  assert.throws(
    () =>
      prepareManifestEntry(docsRoot, entries, 'x', {
        ...base,
        kind: 'playbook',
        actionAliases: ['fix'],
        load: 'reference',
      } as never),
    /cannot defer a playbook/,
  );
  assert.throws(
    () => prepareManifestEntry(docsRoot, entries, 'x', { ...base, owner: '' } as never),
    /invalid owner/,
  );
  assert.throws(
    () => prepareManifestEntry(docsRoot, entries, 'x', { ...base, owner: 'ghost' } as never),
    /unknown owner/,
  );
  assert.throws(
    () => prepareManifestEntry(docsRoot, entries, 'x', { ...base, load: 'reference' } as never),
    /no owner for deferred reference/,
  );
  assert.throws(
    () => prepareManifestEntry(docsRoot, entries, 'x', { ...base, path: '../escape.md' } as never),
    /escapes docs root/,
  );

  const rule = {
    mode: 'systematic',
    aliases: ['systematic'],
    signals: ['bug', 'failure'],
    minSignals: 1,
    section: 'steps',
    requiredArtifacts: ['repro'],
  };
  const deferred = { ...base, load: 'reference', owner: 'owner', activationRules: [rule] };
  assert.ok(prepareManifestEntry(docsRoot, entries, 'deferred', deferred as never));
  assert.throws(
    () =>
      prepareManifestEntry(docsRoot, entries, 'x', { ...base, activationRules: [rule] } as never),
    /deferred topic reference/,
  );
  assert.throws(
    () =>
      prepareManifestEntry(docsRoot, entries, 'x', {
        ...deferred,
        activationRules: [null],
      } as never),
    /invalid activationRules\[0\]/,
  );
  assert.throws(
    () =>
      prepareManifestEntry(docsRoot, entries, 'x', {
        ...deferred,
        activationRules: [{ ...rule, mode: '' }],
      } as never),
    /invalid activationRules mode/,
  );
  assert.throws(
    () =>
      prepareManifestEntry(docsRoot, entries, 'x', {
        ...deferred,
        activationRules: [{ ...rule, section: '' }],
      } as never),
    /invalid activationRules section/,
  );
  assert.throws(
    () =>
      prepareManifestEntry(docsRoot, entries, 'x', {
        ...deferred,
        activationRules: [{ ...rule, minSignals: 9 }],
      } as never),
    /invalid activationRules minSignals/,
  );
  assert.throws(
    () =>
      prepareManifestEntry(docsRoot, entries, 'x', { ...deferred, activationRules: [] } as never),
    /invalid activationRules/,
  );
  assert.throws(
    () =>
      prepareManifestEntry(docsRoot, entries, 'x', {
        ...base,
        conceptAliases: ['exec', 'exec'],
      } as never),
    /duplicate conceptAliases/,
  );
});
