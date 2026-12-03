import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  globalStorageFixture,
  storageFixture,
} from '../../../../__tests__/helpers/memory-storage.js';
import { withStorageTransaction } from '../../storage/storage-transaction.js';
import {
  appendCaptureEvents,
  type CaptureEvent,
  captureEventLimits,
  captureEventsPath,
  newCaptureEventId,
  newCaptureRunId,
  readCaptureEventWindow,
} from '../capture-events.js';
import { projectCaptureEvents } from '../capture-projection.js';

function event(overrides: Partial<CaptureEvent> = {}): CaptureEvent {
  return {
    schemaVersion: 2,
    eventId: newCaptureEventId(),
    runId: newCaptureRunId(),
    at: new Date().toISOString(),
    outcome: 'written',
    reasonCode: 'typed-create-ready',
    ...overrides,
  };
}

test('events persist sanitized entries and the window reports since/truncated', () => {
  const { runtime } = globalStorageFixture();
  const first = event({
    at: '2026-11-29T00:00:00.000Z',
    outcome: 'discovered',
    reasonCode: 'explicit-cross-task-language',
  });
  const second = event({ runId: first.runId, at: '2026-11-29T00:00:01.000Z' });
  const appended = appendCaptureEvents(runtime.stateRoot, [first, second]);
  assert.equal(appended.persisted, true);
  const window = readCaptureEventWindow(runtime.stateRoot);
  assert.equal(window.available, true);
  assert.equal(window.entries.length, 2);
  assert.equal(window.since, '2026-11-29T00:00:00.000Z');
  assert.equal(window.truncated, false);
  const raw = readFileSync(captureEventsPath(runtime.stateRoot), 'utf8');
  assert.equal(raw.includes('prompt'), false);
  for (const line of raw.trim().split('\n')) {
    const parsed = JSON.parse(line) as Record<string, unknown>;
    assert.deepEqual(
      Object.keys(parsed).filter(
        (key) =>
          ![
            'schemaVersion',
            'eventId',
            'runId',
            'at',
            'namespace',
            'projectId',
            'candidateKind',
            'candidateDigest',
            'outcome',
            'reasonCode',
            'memoryId',
          ].includes(key),
      ),
      [],
    );
  }
});

test('retention trims by entry count and age and never reports window counts as history', () => {
  const { runtime } = globalStorageFixture();
  const now = Date.parse('2026-11-29T00:00:00.000Z');
  const old = event({ at: new Date(now - captureEventLimits.maxAgeMs - 1000).toISOString() });
  appendCaptureEvents(runtime.stateRoot, [old], now);
  const batch: CaptureEvent[] = [];
  for (let index = 0; index < captureEventLimits.maxEntries + 5; index += 1) {
    batch.push(event({ at: new Date(now - 1000 + index).toISOString() }));
  }
  appendCaptureEvents(runtime.stateRoot, batch, now);
  const window = readCaptureEventWindow(runtime.stateRoot, now);
  assert.equal(window.entries.length, captureEventLimits.maxEntries);
  assert.equal(window.truncated, true);
  assert.ok(window.since);
  assert.notEqual(window.since, old.at);
});

test('a torn tail line is dropped without losing the queryable window', () => {
  const { runtime } = globalStorageFixture();
  appendCaptureEvents(runtime.stateRoot, [event()]);
  const path = captureEventsPath(runtime.stateRoot);
  writeFileSync(path, `${readFileSync(path, 'utf8')}{"schemaVersion":2,"eventId":broken`);
  const window = readCaptureEventWindow(runtime.stateRoot);
  assert.equal(window.entries.length, 1);
});

test('unwritable diagnostics storage returns capture-diagnostics-unavailable, not a fake success', () => {
  const { root, runtime } = globalStorageFixture();
  // Occupy the diagnostics root path with a regular file so mkdir/lock fails.
  const blocked = join(root, 'blocked-state');
  writeFileSync(blocked, 'not a directory');
  const result = appendCaptureEvents(blocked, [event()]);
  assert.equal(result.persisted, false);
  assert.equal(result.reasonCode, 'capture-diagnostics-unavailable');
  const window = readCaptureEventWindow(blocked);
  assert.equal(window.available, false);
  assert.equal(window.reasonCode, 'capture-diagnostics-unavailable');
  assert.equal(runtime.stateRoot.length > 0, true);
});

test('SQLite capture_events is only a rebuildable projection of the device stream', () => {
  const fixture = storageFixture();
  const events = [event(), event({ outcome: 'skipped', reasonCode: 'one-shot' })];
  appendCaptureEvents(fixture.runtime.stateRoot, events);
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    projectCaptureEvents(db, readCaptureEventWindow(fixture.runtime.stateRoot).entries);
  });
  const rows = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db }) =>
      db.prepare('SELECT event_id, outcome FROM capture_events ORDER BY event_id').all() as Array<{
        event_id: string;
        outcome: string;
      }>,
  );
  assert.equal(rows.length, 2);
  // Rebuilding from an empty window clears the projection without touching the stream.
  withStorageTransaction(fixture.runtime, fixture.projectRoot, ({ db }) => {
    projectCaptureEvents(db, []);
  });
  const cleared = withStorageTransaction(
    fixture.runtime,
    fixture.projectRoot,
    ({ db }) =>
      db.prepare('SELECT COUNT(*) AS total FROM capture_events').get() as { total: number },
  );
  assert.equal(cleared.total, 0);
  assert.equal(existsSync(captureEventsPath(fixture.runtime.stateRoot)), true);
});
