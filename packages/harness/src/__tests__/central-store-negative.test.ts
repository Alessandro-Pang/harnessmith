import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
import {
  initializeCentralStore,
  projectMemoryStoreRoot,
  readCentralStoreManifest,
} from '../lib/memory/central-store.js';
import { resolveProjectMemoryContext } from '../lib/memory/project-memory-context.js';
import {
  backupRegistryRoot,
  bindingPath,
  readProjectBinding,
  storePath,
} from '../lib/memory/project-registry-files.js';
import { projectionRecordPath } from '../lib/memory/projection-record.js';
import { initializeProjectMemory } from '../lib/project/project-memory.js';
import { migrationJournalPath } from '../lib/project/project-memory-journal.js';
import {
  applyProjectMemoryMigration,
  planProjectMemoryMigration,
  rollbackProjectMemoryMigration,
} from '../lib/project/project-memory-migration.js';
import { sameJsonValue } from '../lib/project/project-move-journal.js';
import {
  createProjectProjection,
  projectProjectionStatus,
  removeProjectProjection,
} from '../lib/project/project-projection.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-central-negative-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'checkout');
  mkdirSync(projectRoot, { recursive: true });
  initializeProjectMemory(runtime, projectRoot);
  initTask(runtime, {
    project: projectRoot,
    id: 'negative-task',
    objective: 'Negative central paths',
    acceptance: ['Fail closed'],
    nextAction: 'Verify',
  });
  initializeCentralStore(runtime);
  const proposal = planProjectMemoryMigration(runtime, projectRoot);
  return { root, runtime, projectRoot, proposal };
}

function migrated() {
  const base = fixture();
  applyProjectMemoryMigration(base.runtime, base.projectRoot, base.proposal.proposalId);
  return base;
}

test('sameJsonValue compares arrays and key order deterministically', () => {
  expect(sameJsonValue({ x: [1, 2], y: 'a' }, { y: 'a', x: [1, 2] })).toBe(true);
  expect(sameJsonValue({ x: [1, 2] }, { x: [2, 1] })).toBe(false);
  expect(sameJsonValue([{ a: 1, b: 2 }], [{ b: 2, a: 1 }])).toBe(true);
  expect(sameJsonValue({ a: 1 }, { a: 1, b: undefined })).toBe(false);
});

test('a corrupt or misidentified migration journal is rejected', () => {
  const base = fixture();
  const { runtime, projectRoot, proposal } = base;
  const file = migrationJournalPath(runtime, proposal.proposalId);
  mkdirSync(join(projectMemoryStoreRoot(runtime), 'migrations'), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ schemaVersion: 9 })}\n`);
  expect(() => applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /Invalid migration journal/i,
  );

  writeFileSync(
    file,
    `${JSON.stringify({ schemaVersion: 1, proposalId: 'sha256:other', status: 'complete', appliedDigest: 'x', targetMemoryRoot: 'y' })}\n`,
  );
  expect(() => rollbackProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /Invalid migration journal/i,
  );
});

test('a pending journal without identity fields is never trusted', () => {
  const base = fixture();
  const { runtime, projectRoot, proposal } = base;
  expect(() =>
    applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId, {
      beforeBinding: () => {
        throw new Error('stop');
      },
    }),
  ).toThrow(/stop/i);
  // The failed attempt above quarantined the target; rebuild a pending journal
  // that is structurally valid but missing its binding identity fields.
  const file = migrationJournalPath(runtime, proposal.proposalId);
  const journal = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  delete journal.bindingPreimage;
  writeFileSync(file, `${JSON.stringify({ ...journal, status: 'pending' }, null, 2)}\n`);
  expect(() => applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /missing its identity fields/i,
  );
});

test('repeated quarantines keep every recovery copy under unique names', () => {
  const base = fixture();
  const { runtime, projectRoot, proposal } = base;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    expect(() =>
      applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId, {
        beforeBinding: () => {
          throw new Error('Injected binding crash');
        },
      }),
    ).toThrow(/binding crash/i);
  }
  const trash = join(
    projectMemoryStoreRoot(runtime),
    '.trash',
    proposal.proposalId.replace(/[^a-zA-Z0-9]/g, ''),
  );
  expect(existsSync(join(trash, 'agent-docs'))).toBe(true);
  expect(existsSync(join(trash, 'agent-docs-2'))).toBe(true);
});

test('rollback rejects missing journals, non-central bindings, and tampered targets', () => {
  const base = migrated();
  const { runtime, projectRoot, proposal } = base;
  expect(() => rollbackProjectMemoryMigration(runtime, projectRoot, 'sha256:unknown')).toThrow(
    /journal is missing/i,
  );

  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Expected binding');
  writeFileSync(
    bindingPath(runtime.stateRoot, projectRoot),
    `${JSON.stringify({ ...binding, memoryLayout: 'legacy' }, null, 2)}\n`,
  );
  expect(() => rollbackProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /not using central/i,
  );
  writeFileSync(
    bindingPath(runtime.stateRoot, projectRoot),
    `${JSON.stringify(binding, null, 2)}\n`,
  );

  const file = migrationJournalPath(runtime, proposal.proposalId);
  const journal = JSON.parse(readFileSync(file, 'utf8')) as { targetMemoryRoot: string };
  writeFileSync(
    file,
    `${JSON.stringify({ ...journal, targetMemoryRoot: join(projectRoot, 'elsewhere') }, null, 2)}\n`,
  );
  expect(() => rollbackProjectMemoryMigration(runtime, projectRoot, proposal.proposalId)).toThrow(
    /does not match the active project/i,
  );
});

test('rollback of a pending journal rejects a foreign binding', () => {
  const base = fixture();
  const { runtime, projectRoot, proposal } = base;
  expect(() =>
    applyProjectMemoryMigration(runtime, projectRoot, proposal.proposalId, {
      beforeBinding: () => {
        throw new Error('stop');
      },
    }),
  ).toThrow(/stop/i);
  // Re-create a pending state, then drift the binding away from both identities.
  rmSync(join(projectMemoryStoreRoot(runtime), '.trash'), { recursive: true, force: true });
  const fresh = planProjectMemoryMigration(runtime, projectRoot);
  expect(() =>
    applyProjectMemoryMigration(runtime, projectRoot, fresh.proposalId, {
      beforeRename: () => {
        throw new Error('stop again');
      },
    }),
  ).toThrow(/stop again/i);
  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Expected binding');
  writeFileSync(
    bindingPath(runtime.stateRoot, projectRoot),
    `${JSON.stringify({ ...binding, workspaceId: 'ws_00000000-0000-4000-8000-011111100000' }, null, 2)}\n`,
  );
  expect(() => rollbackProjectMemoryMigration(runtime, projectRoot, fresh.proposalId)).toThrow(
    /does not match the current binding/i,
  );
});

test('plan rejects central bindings without journals, lost manifests, and existing targets', () => {
  const base = migrated();
  const { runtime, projectRoot, proposal } = base;
  rmSync(migrationJournalPath(runtime, proposal.proposalId), { force: true });
  expect(() => planProjectMemoryMigration(runtime, projectRoot)).toThrow(
    /Only a writable legacy project/i,
  );

  const unstore = fixture();
  rmSync(join(projectMemoryStoreRoot(unstore.runtime), '.harnessmith-store.json'), { force: true });
  expect(() => planProjectMemoryMigration(unstore.runtime, unstore.projectRoot)).toThrow(
    /not initialized/i,
  );

  const occupied = fixture();
  mkdirSync(occupied.proposal.targetMemoryRoot, { recursive: true });
  expect(() => planProjectMemoryMigration(occupied.runtime, occupied.projectRoot)).toThrow(
    /already exists/i,
  );
});

test('central store manifest validation and registry identity mismatch fail closed', () => {
  const base = fixture();
  const { runtime } = base;
  const manifest = join(projectMemoryStoreRoot(runtime), '.harnessmith-store.json');
  const original = readFileSync(manifest, 'utf8');
  writeFileSync(manifest, `${JSON.stringify({ schemaVersion: 2 })}\n`);
  expect(() => readCentralStoreManifest(runtime)).toThrow(/Central store manifest/i);
  writeFileSync(manifest, original);

  const store = JSON.parse(readFileSync(storePath(runtime.stateRoot), 'utf8')) as {
    storeId: string;
  };
  writeFileSync(
    storePath(runtime.stateRoot),
    `${JSON.stringify({ ...store, storeId: 'store_00000000-0000-4000-8000-011111100000' }, null, 2)}\n`,
  );
  expect(() => initializeCentralStore(runtime)).toThrow(/identities do not match/i);
});

test('projection status and create handle invalid records and retargeted links', () => {
  const base = migrated();
  const { runtime, projectRoot, proposal } = base;
  rmSync(join(projectRoot, '.agent-docs'), { recursive: true, force: true });
  const link = join(projectRoot, '.agent-docs');
  symlinkSync(proposal.targetMemoryRoot, link, 'dir');
  const recordFile = projectionRecordPath(runtime.stateRoot, projectRoot);
  mkdirSync(join(recordFile, '..'), { recursive: true });
  writeFileSync(recordFile, `${JSON.stringify({ schemaVersion: 2 })}\n`);
  expect(projectProjectionStatus(runtime, projectRoot)).toMatchObject({
    valid: false,
    hasRecord: false,
  });
  expect(createProjectProjection(runtime, projectRoot)).toMatchObject({ action: 'created' });
  expect(projectProjectionStatus(runtime, projectRoot).valid).toBe(true);

  rmSync(link);
  const other = join(base.root, 'other-target');
  mkdirSync(other, { recursive: true });
  symlinkSync(other, link, 'dir');
  expect(() => createProjectProjection(runtime, projectRoot)).toThrow(/identity|context/i);
  expect(() => removeProjectProjection(runtime, projectRoot)).toThrow(/identity mismatch/i);
  expect(existsSync(other)).toBe(true);
});

test('projection create refuses a recoverable link when the store identity is lost', () => {
  const base = migrated();
  const { runtime, projectRoot, proposal } = base;
  rmSync(join(projectRoot, '.agent-docs'), { recursive: true, force: true });
  symlinkSync(proposal.targetMemoryRoot, join(projectRoot, '.agent-docs'), 'dir');
  rmSync(join(projectMemoryStoreRoot(runtime), '.harnessmith-store.json'), { force: true });
  expect(() => createProjectProjection(runtime, projectRoot)).toThrow(
    /verified central project Memory context/i,
  );
});

test('projection create is idempotent once the projection is valid', () => {
  const base = migrated();
  const { runtime, projectRoot } = base;
  rmSync(join(projectRoot, '.agent-docs'), { recursive: true, force: true });
  expect(createProjectProjection(runtime, projectRoot)).toMatchObject({ action: 'created' });
  expect(createProjectProjection(runtime, projectRoot)).toMatchObject({
    action: 'unchanged',
    valid: true,
  });
});

test('projection create removes the link when the record write fails', () => {
  const base = migrated();
  const { runtime, projectRoot } = base;
  rmSync(join(projectRoot, '.agent-docs'), { recursive: true, force: true });
  writeFileSync(join(backupRegistryRoot(runtime.stateRoot), 'projections'), 'obstruction\n');
  expect(() => createProjectProjection(runtime, projectRoot)).toThrow();
  expect(existsSync(join(projectRoot, '.agent-docs'))).toBe(false);
});

test('projection remove requires a binding', () => {
  const base = fixture();
  const unbound = join(base.root, 'unbound-remove');
  mkdirSync(unbound, { recursive: true });
  expect(() => removeProjectProjection(base.runtime, unbound)).toThrow(
    /requires a project binding/i,
  );
});

test('projection status without a binding is invalid and migration rejects symlink sources', () => {
  const base = fixture();
  const { runtime, projectRoot } = base;
  const unbound = join(base.root, 'unbound-checkout');
  mkdirSync(unbound, { recursive: true });
  expect(projectProjectionStatus(runtime, unbound)).toMatchObject({ valid: false });

  symlinkSync(
    join(projectRoot, '.agent-docs', 'core.md'),
    join(projectRoot, '.agent-docs', 'linked.md'),
    'file',
  );
  expect(() => planProjectMemoryMigration(runtime, projectRoot)).toThrow(
    /symbolic link|non-linked/i,
  );
  expect(resolveProjectMemoryContext(runtime, projectRoot).rootKind).toBe('legacy-project');
});
