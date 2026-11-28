import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execa } from 'execa';
import { afterEach, expect, test } from 'vitest';
import {
  backupBundleDigest,
  type ProjectBackupManifest,
} from '../lib/backup/bundle/backup-contract.js';
import { remoteBundleIsValid, remoteManifest } from '../lib/backup/git/git-backup-run-remote.js';
import {
  cleanupBackupGitRoots,
  backupGitCommand as command,
  backupGitFixture as fixture,
} from './helpers/backup-git.js';

afterEach(cleanupBackupGitRoots);

async function externalCheckout(root: string, remote: string, ref: string, name: string) {
  const external = join(root, name);
  await execa('git', ['clone', '--quiet', '--no-checkout', remote, external]);
  await execa('git', ['-C', external, 'checkout', '--quiet', '-B', 'main', `origin/${ref}`]);
  return external;
}

async function commitAndPush(external: string, ref: string, message: string) {
  await execa('git', ['-C', external, 'add', '-A']);
  await execa('git', [
    '-C',
    external,
    '-c',
    'user.name=External Writer',
    '-c',
    'user.email=external@localhost',
    'commit',
    '--quiet',
    '-m',
    message,
  ]);
  await execa('git', ['-C', external, 'push', 'origin', `HEAD:refs/heads/${ref}`]);
}

test('unchanged compares the remote manifest project identity, not only the source digest', async () => {
  const { root, runtime, projectRoot } = fixture();
  const remote = join(root, 'identity-backup.git');
  await execa('git', ['init', '--bare', remote]);
  const enabled = command(runtime, [
    'backup',
    'remote',
    'set',
    remote,
    '--project',
    projectRoot,
    '--json',
  ]);
  command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  const ref = `devices/${String(enabled.deviceId)}/main`;

  const external = await externalCheckout(root, remote, ref, 'identity-checkout');
  const manifestPath = join(external, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ProjectBackupManifest;
  manifest.project.projectId = 'prj_11111111-1111-4111-8111-111111111111';
  manifest.bundleDigest = backupBundleDigest(manifest);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  await commitAndPush(external, ref, 'foreign project identity');

  const result = command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  expect(result.action).toBe('uploaded');
  const repaired = JSON.parse(
    (await execa('git', ['--git-dir', remote, 'show', `${ref}:manifest.json`])).stdout,
  ) as ProjectBackupManifest;
  expect(repaired.project.projectId).toBe(String(enabled.projectId));
});

test('remoteBundleIsValid returns false when materialization fails instead of throwing', () => {
  const { root } = fixture();
  const checkout = join(root, 'broken-checkout');
  mkdirSync(checkout, { recursive: true });
  writeFileSync(
    join(checkout, 'manifest.json'),
    JSON.stringify({
      sourceDigest: `sha256:${'a'.repeat(64)}`,
      bundleDigest: `sha256:${'b'.repeat(64)}`,
    }),
  );
  expect(remoteBundleIsValid(checkout, join(root, 'validation'))).toBe(false);
});

test('a remote bundle missing resources is rebuilt instead of failing as offline', async () => {
  const { root, runtime, projectRoot } = fixture();
  const remote = join(root, 'missing-resources-backup.git');
  await execa('git', ['init', '--bare', remote]);
  const enabled = command(runtime, [
    'backup',
    'remote',
    'set',
    remote,
    '--project',
    projectRoot,
    '--json',
  ]);
  command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  const ref = `devices/${String(enabled.deviceId)}/main`;

  const external = await externalCheckout(root, remote, ref, 'missing-resources-checkout');
  await execa('git', ['-C', external, 'rm', '-r', '--quiet', 'resources']);
  await commitAndPush(external, ref, 'drop resources');

  const result = command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  expect(result.action).toBe('uploaded');
  const status = command(runtime, ['backup', 'status', '--project', projectRoot, '--json']);
  expect(status.lastAttempt).toMatchObject({ outcome: 'success', stage: 'complete' });
});

const validDigest = `sha256:${'c'.repeat(64)}`;
const validProject = {
  projectId: 'prj_11111111-1111-4111-8111-111111111111',
  displayName: 'remote-manifest-fixture',
  remoteAliases: ['https://example.com/project.git'],
};

function manifestFixture(root: string, name: string, manifest: unknown): string {
  const dir = join(root, `manifest-${name}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  return dir;
}

test('remoteManifest rejects invalid digests even when the remaining shape is valid', () => {
  const { root } = fixture();
  const base = { sourceDigest: validDigest, bundleDigest: validDigest, project: validProject };
  expect(() =>
    remoteManifest(manifestFixture(root, 'bad-source', { ...base, sourceDigest: 'sha256:xyz' })),
  ).toThrow(/Remote backup manifest is invalid/);
  expect(() =>
    remoteManifest(manifestFixture(root, 'bad-bundle', { ...base, bundleDigest: 42 })),
  ).toThrow(/Remote backup manifest is invalid/);
});

test('remoteManifest rejects malformed project identity and non-string remote aliases', () => {
  const { root } = fixture();
  const base = { sourceDigest: validDigest, bundleDigest: validDigest };
  const invalidProjects: Array<[string, unknown]> = [
    ['missing', undefined],
    ['null', null],
    ['numeric-id', { ...validProject, projectId: 42 }],
    ['missing-name', { projectId: validProject.projectId, remoteAliases: [] }],
    ['scalar-aliases', { ...validProject, remoteAliases: 'not-an-array' }],
    ['mixed-aliases', { ...validProject, remoteAliases: ['https://example.com/p.git', 42] }],
  ];
  for (const [name, project] of invalidProjects) {
    expect(() => remoteManifest(manifestFixture(root, name, { ...base, project }))).toThrow(
      /Remote backup manifest is invalid/,
    );
  }
});

test('remoteManifest returns a normalized summary for a self-consistent manifest', () => {
  const { root } = fixture();
  const dir = manifestFixture(root, 'valid', {
    sourceDigest: validDigest,
    bundleDigest: validDigest,
    project: validProject,
  });
  expect(remoteManifest(dir)).toEqual({
    sourceDigest: validDigest,
    bundleDigest: validDigest,
    project: validProject,
  });
});
