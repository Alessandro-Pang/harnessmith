import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  ensureProjectBinding,
  listProjectBindings,
  readProjectBinding,
  readProjectIdentity,
} from '../lib/memory/project/project-binding.js';
import {
  bindingPath,
  findIdentityByAliases,
  identityPath,
  readStore,
  storePath,
} from '../lib/memory/project/project-registry-files.js';
import { normalizeRemoteAlias } from '../lib/memory/project/remote-alias.js';

const temporaryRoots: string[] = [];
afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-backup-identity-'));
  temporaryRoots.push(root);
  return root;
}

describe('project backup remote aliases', () => {
  test('normalizes equivalent GitHub SSH and HTTPS URLs without credentials', () => {
    expect(normalizeRemoteAlias('git@github.com:Team/Example.git')).toBe('github.com/team/example');
    const userInfo = ['user', 'not-a-real-credential'].join(':');
    expect(
      normalizeRemoteAlias(`https://${userInfo}@GitHub.com/Team/Example.git?token=secret`),
    ).toBe('github.com/team/example');
  });

  test('preserves generic repository path case and non-default ports', () => {
    expect(normalizeRemoteAlias('ssh://git@git.example.com:2222/Team/Example.git')).toBe(
      'git.example.com:2222/Team/Example',
    );
    expect(normalizeRemoteAlias('git@example.com:Team/Example.git')).toBe(
      'example.com/Team/Example',
    );
    expect(normalizeRemoteAlias('https://example.com/Team/Example.git')).toBe(
      'example.com/Team/Example',
    );
  });

  test('does not create a cross-device alias for unsupported or local remotes', () => {
    expect(normalizeRemoteAlias('/srv/git/example.git')).toBeUndefined();
    expect(normalizeRemoteAlias('file:///srv/git/example.git')).toBeUndefined();
    expect(normalizeRemoteAlias('not a remote')).toBeUndefined();
    expect(normalizeRemoteAlias('https://example.com/')).toBeUndefined();
  });

  test('persists stable project and workspace identities for repeated exports', () => {
    const root = temporaryRoot();
    const projectRoot = join(root, 'project-a');
    mkdirSync(projectRoot, { recursive: true });
    const stateRoot = join(root, 'state');
    const remoteUrls = ['git@github.com:Team/Example.git'];

    const first = ensureProjectBinding({ stateRoot, projectRoot, remoteUrls });
    const second = ensureProjectBinding({ stateRoot, projectRoot, remoteUrls });

    expect(second).toEqual(first);
    expect(first.projectId).toMatch(/^prj_[a-f0-9-]{36}$/);
    expect(first.workspaceId).toMatch(/^ws_[a-f0-9-]{36}$/);
    expect(readProjectBinding(stateRoot, projectRoot)).toEqual(first);
    expect(listProjectBindings(stateRoot)).toEqual([first]);
    expect(readProjectIdentity(stateRoot, first.projectId).remoteAliases).toEqual([
      'github.com/team/example',
    ]);
    expect(
      JSON.parse(readFileSync(join(stateRoot, 'project-backup', 'store.json'), 'utf8')).storeId,
    ).toBe(first.storeId);
  });

  test('reuses a unique existing remote candidate for another checkout', () => {
    const root = temporaryRoot();
    const stateRoot = join(root, 'state');
    const remoteUrls = ['https://github.com/Team/Example.git'];
    const firstRoot = join(root, 'clone-a');
    const secondRoot = join(root, 'clone-b');
    mkdirSync(firstRoot, { recursive: true });
    mkdirSync(secondRoot, { recursive: true });

    const first = ensureProjectBinding({ stateRoot, projectRoot: firstRoot, remoteUrls });
    const second = ensureProjectBinding({ stateRoot, projectRoot: secondRoot, remoteUrls });

    expect(second.projectId).toBe(first.projectId);
    expect(second.workspaceId).not.toBe(first.workspaceId);
    expect(listProjectBindings(stateRoot)).toHaveLength(2);
  });

  test('rejects an unknown explicitly requested project ID', () => {
    const root = temporaryRoot();
    const projectRoot = join(root, 'project-a');
    mkdirSync(projectRoot, { recursive: true });
    expect(() =>
      ensureProjectBinding({
        stateRoot: join(root, 'state'),
        projectRoot,
        projectId: 'prj_00000000-0000-4000-8000-000000000000',
        remoteUrls: [],
      }),
    ).toThrow(/unknown project/i);
  });

  test('returns empty bindings for an uninitialized registry', () => {
    const root = temporaryRoot();
    expect(listProjectBindings(join(root, 'state'))).toEqual([]);
  });

  test('rejects malformed store and binding identities without rewriting them', () => {
    const root = temporaryRoot();
    const stateRoot = join(root, 'state');
    const projectRoot = join(root, 'project');
    mkdirSync(projectRoot, { recursive: true });
    const binding = ensureProjectBinding({
      stateRoot,
      projectRoot,
      remoteUrls: ['git@github.com:Team/Example.git'],
    });
    const originalStore = readFileSync(storePath(stateRoot), 'utf8');
    writeFileSync(storePath(stateRoot), '{}');
    expect(() => readStore(stateRoot)).toThrow(/invalid backup store identity/i);
    writeFileSync(storePath(stateRoot), originalStore);

    writeFileSync(bindingPath(stateRoot, projectRoot), '{}');
    expect(() => readProjectBinding(stateRoot, projectRoot)).toThrow(/invalid project binding/i);
    expect(readProjectIdentity(stateRoot, binding.projectId).projectId).toBe(binding.projectId);
  });

  test('rejects non-directory binding state and symlinked identity state', () => {
    const root = temporaryRoot();
    const stateRoot = join(root, 'state');
    const bindingRoot = join(stateRoot, 'project-backup', 'bindings');
    mkdirSync(join(stateRoot, 'project-backup'), { recursive: true });
    writeFileSync(bindingRoot, 'not a directory');
    expect(() => listProjectBindings(stateRoot)).toThrow(/invalid project binding directory/i);

    if (process.platform !== 'win32') {
      const identityRoot = join(stateRoot, 'project-backup', 'identities');
      const identityTarget = join(stateRoot, 'actual-identities');
      mkdirSync(identityTarget, { recursive: true });
      symlinkSync(identityTarget, identityRoot, 'dir');
      expect(() => findIdentityByAliases(stateRoot, ['github.com/team/example'])).toThrow(
        /invalid project identity directory/i,
      );
    }
  });

  test('rejects non-directory checkouts and rebinding a different project', () => {
    const root = temporaryRoot();
    const stateRoot = join(root, 'state');
    const file = join(root, 'not-a-project');
    writeFileSync(file, 'not a directory');
    expect(() => ensureProjectBinding({ stateRoot, projectRoot: file, remoteUrls: [] })).toThrow(
      /not a directory/i,
    );

    const projectRoot = join(root, 'project');
    mkdirSync(projectRoot, { recursive: true });
    const first = ensureProjectBinding({ stateRoot, projectRoot, remoteUrls: [] });
    expect(() =>
      ensureProjectBinding({
        stateRoot,
        projectRoot,
        projectId: 'prj_00000000-0000-4000-8000-000000000000',
        remoteUrls: [],
      }),
    ).toThrow(new RegExp(`already bound to ${first.projectId}`, 'i'));
  });

  test('rejects malformed project identities and linked binding entries', () => {
    const root = temporaryRoot();
    const stateRoot = join(root, 'state');
    const projectRoot = join(root, 'project');
    mkdirSync(projectRoot, { recursive: true });
    const binding = ensureProjectBinding({
      stateRoot,
      projectRoot,
      remoteUrls: ['git@github.com:Team/Example.git'],
    });
    writeFileSync(identityPath(stateRoot, binding.projectId), '{}');
    expect(() => readProjectIdentity(stateRoot, binding.projectId)).toThrow(
      /invalid backup project identity/i,
    );

    if (process.platform !== 'win32') {
      const linked = join(stateRoot, 'project-backup', 'bindings', 'linked.json');
      symlinkSync(bindingPath(stateRoot, projectRoot), linked);
      expect(() => listProjectBindings(stateRoot)).toThrow(/invalid project binding entry/i);
    }
  });

  test('rejects multiple identities for the same remote alias', () => {
    const root = temporaryRoot();
    const stateRoot = join(root, 'state');
    const projectRoot = join(root, 'project');
    mkdirSync(projectRoot, { recursive: true });
    const binding = ensureProjectBinding({
      stateRoot,
      projectRoot,
      remoteUrls: ['git@github.com:Team/Example.git'],
    });
    const identity = readProjectIdentity(stateRoot, binding.projectId);
    const duplicateId = 'prj_11111111-1111-4111-8111-111111111111';
    writeFileSync(
      identityPath(stateRoot, duplicateId),
      `${JSON.stringify({ ...identity, projectId: duplicateId }, null, 2)}\n`,
    );
    expect(() => findIdentityByAliases(stateRoot, ['github.com/team/example'])).toThrow(
      /multiple projects/i,
    );
  });

  test('rejects old schemaVersion 1 and memoryLayout bindings fail-closed', () => {
    const root = temporaryRoot();
    const stateRoot = join(root, 'state');
    const projectRoot = join(root, 'project');
    mkdirSync(projectRoot, { recursive: true });
    const binding = ensureProjectBinding({ stateRoot, projectRoot, remoteUrls: [] });
    expect(binding.schemaVersion).toBe(2);
    expect(binding).not.toHaveProperty('memoryLayout');

    const oldRecord = { ...binding, schemaVersion: 1 };
    writeFileSync(bindingPath(stateRoot, projectRoot), `${JSON.stringify(oldRecord, null, 2)}\n`);
    expect(() => readProjectBinding(stateRoot, projectRoot)).toThrow(/invalid project binding/i);
    expect(() => listProjectBindings(stateRoot)).toThrow(/invalid project binding/i);

    const layoutRecord = { ...binding, memoryLayout: 'central' };
    writeFileSync(
      bindingPath(stateRoot, projectRoot),
      `${JSON.stringify(layoutRecord, null, 2)}\n`,
    );
    expect(() => readProjectBinding(stateRoot, projectRoot)).toThrow(/invalid project binding/i);
  });
});
