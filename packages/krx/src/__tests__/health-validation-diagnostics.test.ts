import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test, vi } from 'vitest';

vi.mock('../lib/memory/storage/storage-check.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/memory/storage/storage-check.js')>();
  return {
    ...actual,
    storageCheck() {
      throw new Error('injected storage check failure');
    },
  };
});

import { createHealthReport } from '../lib/health/health.js';
import { initializeStorageRoot } from '../lib/memory/storage/storage-layout.js';
import { harnessRuntime } from './helpers/harness.js';

test('health surfaces the storage check failure without throwing', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-health-diagnostic-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  mkdirSync(runtime.memoryHome, { recursive: true });
  initializeStorageRoot(runtime.memoryHome);

  const check = createHealthReport(runtime).checks.find(({ id }) => id === 'global-memory');

  assert.equal(check?.status, 'failed');
  assert.equal(check?.message, 'injected storage check failure');
  assert.deepEqual(check?.details, [runtime.memoryHome]);
});
