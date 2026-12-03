import assert from 'node:assert/strict';
import { test } from 'vitest';
import { centralProjectFixture } from '../../../__tests__/helpers/central-project-memory.js';
import { capturedIo } from '../../../__tests__/helpers/harness.js';
import type { TaskRecord } from '../../../types.js';
import { assertBlockedBy } from '../task-dependencies.js';
import { taskPath, writeTask } from '../task-store.js';

/**
 * Dependency graph validation must distinguish a shared ancestor (diamond /
 * converging chains) from a real cycle: a node reached twice through different
 * branches is not a cycle unless it is still on the active DFS path.
 */

function seedTask(
  fixture: ReturnType<typeof centralProjectFixture>,
  id: string,
  blockedBy: string[],
): void {
  const created = '2026-11-29T00:00:00.000Z';
  const task: TaskRecord = {
    schemaVersion: 4,
    id,
    objective: `Dependency graph node ${id}`,
    status: 'in_progress',
    created,
    updated: created,
    projectRoot: fixture.projectRoot,
    projectId: fixture.binding.projectId,
    workspaceId: fixture.binding.workspaceId,
    nextAction: 'Continue',
    baseline: { branch: null, head: null, dirty: null },
    blockedBy,
    acceptance: [{ id: 'criterion-1', description: 'Safe', status: 'pending', evidence: [] }],
    checkpoints: [],
  };
  writeTask(
    taskPath(fixture.projectRoot, id, fixture.taskRoot),
    task,
    capturedIo(),
    fixture.taskRoot,
  );
}

function identity(
  fixture: ReturnType<typeof centralProjectFixture>,
  id: string,
  blockedBy: string[],
) {
  return { id, projectId: fixture.binding.projectId, blockedBy };
}

test('a diamond dependency graph is not a cycle', () => {
  const fixture = centralProjectFixture();
  seedTask(fixture, 'shared', []);
  seedTask(fixture, 'left', ['shared']);
  seedTask(fixture, 'right', ['shared']);
  assert.doesNotThrow(() =>
    assertBlockedBy(
      identity(fixture, 'top', ['left', 'right']),
      fixture.projectRoot,
      fixture.taskRoot,
    ),
  );
});

test('converging chains of different lengths reach the same ancestor without a false cycle', () => {
  const fixture = centralProjectFixture();
  seedTask(fixture, 'base', []);
  seedTask(fixture, 'short', ['base']);
  seedTask(fixture, 'mid', ['base']);
  seedTask(fixture, 'long', ['mid']);
  assert.doesNotThrow(() =>
    assertBlockedBy(
      identity(fixture, 'top', ['short', 'long']),
      fixture.projectRoot,
      fixture.taskRoot,
    ),
  );
});

test('a cycle closing on the task itself is still rejected', () => {
  const fixture = centralProjectFixture();
  seedTask(fixture, 'a', ['top']);
  assert.throws(
    () => assertBlockedBy(identity(fixture, 'top', ['a']), fixture.projectRoot, fixture.taskRoot),
    /cycle detected at: top/,
  );
});

test('a cycle behind one branch is rejected even when another branch is acyclic', () => {
  const fixture = centralProjectFixture();
  seedTask(fixture, 'clean', []);
  seedTask(fixture, 'b', ['c']);
  seedTask(fixture, 'c', ['b']);
  assert.throws(
    () =>
      assertBlockedBy(
        identity(fixture, 'top', ['clean', 'b']),
        fixture.projectRoot,
        fixture.taskRoot,
      ),
    /cycle detected/,
  );
});

test('multiple disjoint cycles behind the new edges are rejected', () => {
  const fixture = centralProjectFixture();
  seedTask(fixture, 'a', ['b']);
  seedTask(fixture, 'b', ['a']);
  seedTask(fixture, 'x', ['y']);
  seedTask(fixture, 'y', ['x']);
  assert.throws(
    () =>
      assertBlockedBy(identity(fixture, 'top', ['a', 'x']), fixture.projectRoot, fixture.taskRoot),
    /cycle detected/,
  );
});

test('a self-referential dependency is rejected before any graph walk', () => {
  const fixture = centralProjectFixture();
  assert.throws(
    () => assertBlockedBy(identity(fixture, 'top', ['top']), fixture.projectRoot, fixture.taskRoot),
    /self-referential/,
  );
});

test('a sibling dependency between direct blockers is not a cycle', () => {
  const fixture = centralProjectFixture();
  seedTask(fixture, 'a', []);
  seedTask(fixture, 'b', ['a']);
  assert.doesNotThrow(() =>
    assertBlockedBy(identity(fixture, 'top', ['a', 'b']), fixture.projectRoot, fixture.taskRoot),
  );
});

test('direct blockers are explored one branch at a time in either order', () => {
  const fixture = centralProjectFixture();
  seedTask(fixture, 'a', []);
  seedTask(fixture, 'b', ['a']);
  seedTask(fixture, 'c', ['b']);
  seedTask(fixture, 'd', ['c']);
  assert.doesNotThrow(() =>
    assertBlockedBy(identity(fixture, 'top', ['b', 'a']), fixture.projectRoot, fixture.taskRoot),
  );
  assert.doesNotThrow(() =>
    assertBlockedBy(identity(fixture, 'top', ['a', 'd']), fixture.projectRoot, fixture.taskRoot),
  );
});

test('a real cycle between sibling blockers is still rejected', () => {
  const fixture = centralProjectFixture();
  seedTask(fixture, 'a', ['b']);
  seedTask(fixture, 'b', ['a']);
  assert.throws(
    () =>
      assertBlockedBy(identity(fixture, 'top', ['a', 'b']), fixture.projectRoot, fixture.taskRoot),
    /cycle detected/,
  );
});
