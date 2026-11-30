import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { initTask } from '../../../commands/task/task.js';
import { selectWorkStateResources } from '../../backup/bundle/backup-selection.js';
import { centralProjectTaskRoot } from '../../memory/project/central-store.js';
import { readProjectBinding } from '../../memory/project/project-registry-files.js';
import { updateToolInventory } from '../inventory.js';

test('tool inventory never enters backup or sync resources', () => {
  const root = mkdtempSync(join(tmpdir(), 'krx-tools-portability-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(join(root, 'home'));
  const projectRoot = join(root, 'project');
  mkdirSync(projectRoot, { recursive: true });
  initTask(runtime, {
    project: projectRoot,
    id: 'inventory-boundary',
    objective: 'Keep machine tool evidence outside portable Memory',
    acceptance: ['Tool inventory is not exported'],
    nextAction: 'Check the backup resource boundary',
  });

  const update = updateToolInventory(
    runtime,
    [
      {
        id: 'ripgrep',
        kind: 'cli',
        capabilities: ['content-search'],
        tier: 'p1',
        invocation: { command: 'rg' },
        status: 'verified',
        source: 'path-scan',
        scope: 'machine',
        scopeKey: 'local',
        executionId: 'local',
        os: process.platform,
        checkedAt: '2026-11-29T00:00:00.000Z',
      },
    ],
    true,
  );
  assert.equal(update.action, 'applied');
  const inventoryPath = join(runtime.stateRoot, 'tools', 'inventory.yaml');
  assert.equal(existsSync(inventoryPath), true);

  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Expected a project binding');
  const taskRoot = centralProjectTaskRoot(runtime, binding.projectId);
  const resources = selectWorkStateResources(projectRoot, taskRoot);
  assert.equal(
    resources.some(
      (resource) =>
        resource.path.includes('tools/inventory') ||
        resource.content.includes('executionId: local'),
    ),
    false,
  );
});
