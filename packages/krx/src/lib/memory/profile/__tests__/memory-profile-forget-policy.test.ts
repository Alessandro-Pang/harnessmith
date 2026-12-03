import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, harnessRuntime } from '../../../../__tests__/helpers/harness.js';
import { runCli } from '../../../../cli.js';
import { removeProfileEntry } from '../../../../commands/memory/memory-profile.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import { readProfileEntries, reconcileProfileEntry } from '../profile-store.js';

const now = '2026-12-02T00:00:00.000Z';

function fixture(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  return { root, runtime };
}

function seed(runtime: ReturnType<typeof harnessRuntime>, key: string, value: string) {
  withStorageTransaction(runtime, 'global', ({ db }) =>
    reconcileProfileEntry(
      db,
      { key, value, evidence: 'explicit', confidence: 'high', sourceRef: 'chat:2026-12-01' },
      now,
    ),
  );
}

/** Issue 2: forget requires an explicit key; the CLI never auto-selects an entry. */
test('forget-profile without an explicit key is rejected before any write', () => {
  const { runtime } = fixture('kyrbis-forget-nokey-');
  seed(runtime, 'communication.conclusion-first', 'Lead with the conclusion.');
  assert.throws(
    () => runCli(['memory', 'forget-profile', '--json'], { runtime, io: capturedIo() }),
    /requires payload option key/,
  );
  const entries = withStorageTransaction(runtime, 'global', ({ db }) => readProfileEntries(db));
  assert.equal(entries.length, 1);
});

/** Issue 2: an unregistered (free-form/guessed) dimension key fails closed. */
test('forget-profile rejects a key that is not a registered stable dimension', () => {
  const { runtime } = fixture('kyrbis-forget-unregistered-');
  seed(runtime, 'communication.conclusion-first', 'Lead with the conclusion.');
  assert.throws(
    () => removeProfileEntry(runtime, { key: 'my-made-up-preference' }, capturedIo()),
    /not a registered stable dimension/,
  );
  const entries = withStorageTransaction(runtime, 'global', ({ db }) => readProfileEntries(db));
  assert.equal(entries.length, 1);
});

/** Issue 2: a precise registered-key forget still removes exactly that entry. */
test('forget-profile with an exact registered key removes only that entry', () => {
  const { runtime } = fixture('kyrbis-forget-exact-');
  seed(runtime, 'communication.conclusion-first', 'Lead with the conclusion.');
  seed(runtime, 'engineering.library-preference', 'HTTP 用 got');
  const removed = removeProfileEntry(
    runtime,
    { key: 'communication.conclusion-first' },
    capturedIo(),
  );
  assert.equal(removed.action, 'updated');
  const entries = withStorageTransaction(runtime, 'global', ({ db }) => readProfileEntries(db));
  assert.deepEqual(
    entries.map((entry) => entry.key),
    ['engineering.library-preference'],
  );
});

/** Issue 2: a single existing entry is never auto-selected by an ambiguous CLI call. */
test('forget-profile does not delete the sole entry when no key is supplied via payload', () => {
  const { root, runtime } = fixture('kyrbis-forget-ambiguous-');
  seed(runtime, 'communication.conclusion-first', 'Lead with the conclusion.');
  const payload = join(root, 'forget.json');
  // An empty payload carries no explicit dimension; it must not guess the only entry.
  writeFileSync(payload, JSON.stringify({}));
  assert.throws(
    () =>
      runCli(['memory', 'forget-profile', '--payload-file', payload, '--json'], {
        runtime,
        io: capturedIo(),
      }),
    /requires payload option key/,
  );
  const entries = withStorageTransaction(runtime, 'global', ({ db }) => readProfileEntries(db));
  assert.equal(entries.length, 1);
});
