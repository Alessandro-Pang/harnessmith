import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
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
} from '../lib/memory/project/central-store.js';
import { resolveProjectMemoryContext } from '../lib/memory/project/project-memory-context.js';
import {
  backupRegistryRoot,
  readProjectBinding,
  storePath,
} from '../lib/memory/project/project-registry-files.js';
import { projectionRecordPath } from '../lib/memory/project/projection-record.js';
import { namespaceId, projectNamespace } from '../lib/memory/storage/memory-identity.js';
import { initializeProjectMemory, verifyProjectMemory } from '../lib/project/project-memory.js';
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
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-central-negative-'));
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
  const memoryRoot = resolveProjectMemoryContext(runtime, projectRoot).memoryRoot;
  return { root, runtime, projectRoot, memoryRoot };
}

test('sameJsonValue compares arrays and key order deterministically', () => {
  expect(sameJsonValue({ x: [1, 2], y: 'a' }, { y: 'a', x: [1, 2] })).toBe(true);
  expect(sameJsonValue({ x: [1, 2] }, { x: [2, 1] })).toBe(false);
  expect(sameJsonValue([{ a: 1, b: 2 }], [{ b: 2, a: 1 }])).toBe(true);
  expect(sameJsonValue({ a: 1 }, { a: 1, b: undefined })).toBe(false);
});

test('central store manifest validation and registry identity mismatch fail closed', () => {
  const base = fixture();
  const { runtime } = base;
  const manifest = join(projectMemoryStoreRoot(runtime), '.kyrbis-store.json');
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
  const base = fixture();
  const { runtime, projectRoot, memoryRoot } = base;
  const link = join(projectRoot, '.agent-docs');
  symlinkSync(memoryRoot, link, 'dir');
  const recordFile = projectionRecordPath(runtime.stateRoot, projectRoot);
  mkdirSync(join(recordFile, '..'), { recursive: true });
  writeFileSync(recordFile, `${JSON.stringify({ schemaVersion: 2 })}\n`);
  expect(projectProjectionStatus(runtime, projectRoot)).toMatchObject({
    valid: false,
    hasRecord: false,
  });
  expect(createProjectProjection(runtime, projectRoot)).toMatchObject({ action: 'created' });
  expect(projectProjectionStatus(runtime, projectRoot).valid).toBe(true);

  unlinkSync(link);
  const other = join(base.root, 'other-target');
  mkdirSync(other, { recursive: true });
  symlinkSync(other, link, 'dir');
  expect(() => createProjectProjection(runtime, projectRoot)).toThrow(/identity|context/i);
  expect(() => removeProjectProjection(runtime, projectRoot)).toThrow(/identity mismatch/i);
  expect(existsSync(other)).toBe(true);
});

test('projection create refuses a recoverable link when the store identity is lost', () => {
  const base = fixture();
  const { runtime, projectRoot, memoryRoot } = base;
  symlinkSync(memoryRoot, join(projectRoot, '.agent-docs'), 'dir');
  rmSync(join(projectMemoryStoreRoot(runtime), '.kyrbis-store.json'), { force: true });
  expect(() => createProjectProjection(runtime, projectRoot)).toThrow(
    /verified central project Memory context/i,
  );
});

test('projection create is idempotent once the projection is valid', () => {
  const base = fixture();
  const { runtime, projectRoot } = base;
  expect(createProjectProjection(runtime, projectRoot)).toMatchObject({ action: 'created' });
  expect(createProjectProjection(runtime, projectRoot)).toMatchObject({
    action: 'unchanged',
    valid: true,
  });
});

test('projection create removes the link when the record write fails', () => {
  const base = fixture();
  const { runtime, projectRoot } = base;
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

test('projection status without a binding is invalid and linked memory trees fail closed', () => {
  const base = fixture();
  const { runtime, projectRoot, memoryRoot } = base;
  const unbound = join(base.root, 'unbound-checkout');
  mkdirSync(unbound, { recursive: true });
  expect(projectProjectionStatus(runtime, unbound)).toMatchObject({ valid: false });

  const binding = readProjectBinding(runtime.stateRoot, projectRoot);
  if (!binding) throw new Error('Expected a binding');
  const namespaceDir = join(
    memoryRoot,
    'content',
    namespaceId(projectNamespace(binding.projectId)),
  );
  mkdirSync(namespaceDir, { recursive: true });
  symlinkSync(join(base.root, 'outside.md'), join(namespaceDir, 'linked.md'), 'file');
  expect(() => verifyProjectMemory(runtime, projectRoot)).toThrow(/Memory check failed/i);
  expect(readProjectBinding(runtime.stateRoot, projectRoot)).toBeDefined();
});
