import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { initTask } from '../commands/task/task.js';
import { sha256Text } from '../lib/filesystem/sha256.js';
import { initializeCentralStore } from '../lib/memory/central-store.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import {
  applyProjectMemoryMigration,
  planProjectMemoryMigration,
} from '../lib/project/project-memory-migration.js';
import { harnessRuntime } from './helpers/harness.js';

// The apply re-read of migration entries must be matched against the proposal
// digest again; a drift between plan and the staged entries must fail closed.
vi.mock('../lib/project/migration-entries.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/project/migration-entries.js')>();
  const legacyCalls = new Map<string, number>();
  return {
    ...actual,
    migrationEntries: (memoryRoot: string) => {
      const entries = actual.migrationEntries(memoryRoot);
      if (!memoryRoot.endsWith('.agent-docs')) return entries;
      const calls = (legacyCalls.get(memoryRoot) ?? 0) + 1;
      legacyCalls.set(memoryRoot, calls);
      // Call 1: plan. Call 2: apply re-plan. Call 3: apply entries re-read.
      if (calls !== 3) return entries;
      return entries.map((entry) =>
        entry.path.endsWith('task.json')
          ? {
              ...entry,
              content: `${entry.content}\n`,
              sha256: sha256Text(`${entry.content}\n`),
            }
          : entry,
      );
    },
  };
});

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('apply rejects entries that no longer match the proposal digest', () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-migration-entries-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  initializeProjectMemory(runtime, projectRoot);
  initTask(runtime, {
    project: projectRoot,
    id: 'entries-task',
    objective: 'Re-match entries against the proposal digest',
    acceptance: ['Reject drifted entries'],
    nextAction: 'Verify digest re-match',
  });
  initializeCentralStore(runtime);
  const proposal = planProjectMemoryMigration(runtime, projectRoot);

  expect(() => applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /stale|changed|match/i,
  );
  expect(existsSync(proposal.targetMemoryRoot)).toBe(false);
});
