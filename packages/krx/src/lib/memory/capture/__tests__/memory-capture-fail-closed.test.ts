import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { storageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { parseCapturePayload } from '../capture-payload.js';
import { runCapturePipeline } from '../capture-pipeline.js';

const event = { source: 'chat' as const, text: '这个仓库以后所有变更都先跑定向测试' };

function payloadFile(contents: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'krx-capture-payload-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'payload.json');
  writeFileSync(path, JSON.stringify(contents));
  return path;
}

test('a non-boolean taskReadOnly is rejected instead of silently enabling writes', () => {
  assert.throws(
    () => parseCapturePayload(payloadFile({ events: [event], taskReadOnly: 'true' })),
    /taskReadOnly must be a boolean/u,
  );
});

test('a non-boolean authorized self report is rejected instead of silently dropped', () => {
  assert.throws(
    () => parseCapturePayload(payloadFile({ events: [event], authorized: 'yes' })),
    /authorized must be a boolean/u,
  );
});

test('a non-string origin self report is rejected instead of silently dropped', () => {
  assert.throws(
    () => parseCapturePayload(payloadFile({ events: [event], origin: 7 })),
    /origin must be a string/u,
  );
});

test('a conflicting project context fails the candidate instead of proposing', () => {
  const fixture = storageFixture();
  const project = mkdtempSync(join(tmpdir(), 'krx-capture-conflict-'));
  onTestFinished(() => rmSync(project, { recursive: true, force: true }));
  // An occupied real `.agent-docs` directory without a binding is a fail-closed conflict.
  mkdirSync(join(project, '.agent-docs'));

  const result = runCapturePipeline(fixture.runtime, project, { events: [event] });

  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0]?.outcome, 'failed');
  assert.equal(result.candidates[0]?.reasonCode, 'storage-inconsistent');
});

test('an unbound project still proposes instead of failing', () => {
  const fixture = storageFixture();
  const project = mkdtempSync(join(tmpdir(), 'krx-capture-unbound-'));
  onTestFinished(() => rmSync(project, { recursive: true, force: true }));

  const result = runCapturePipeline(fixture.runtime, project, { events: [event] });

  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0]?.outcome, 'proposed');
});
