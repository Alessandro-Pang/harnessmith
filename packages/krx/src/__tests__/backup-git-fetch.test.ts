import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { execa } from 'execa';
import { afterEach, expect, test } from 'vitest';
import { exportProjectBackup, inspectProjectBackup } from '../lib/backup/bundle/backup-export.js';
import { materializeGitBackup } from '../lib/backup/git/git-backup-fetch.js';
import {
  backupGitMemoryDocument,
  cleanupBackupGitRoots,
  backupGitCommand as command,
  backupGitFixture as fixture,
} from './helpers/backup-git.js';

afterEach(cleanupBackupGitRoots);

function fetchesRoot(runtime: { stateRoot: string }): string {
  return join(runtime.stateRoot, 'project-backup', 'fetches');
}

function leftoverClaims(runtime: { stateRoot: string }): string[] {
  const root = fetchesRoot(runtime);
  if (!existsSync(root)) return [];
  return readdirSync(root).filter((entry) => entry.startsWith('.'));
}

async function uploadedRemote(
  root: string,
  runtime: ReturnType<typeof fixture>['runtime'],
  projectRoot: string,
) {
  const remote = join(root, 'fetch-backup.git');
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
  return { remote, enabled };
}

test('materialization shallow-fetches only its own device ref', async () => {
  const { root, runtime, projectRoot } = fixture();
  const { remote, enabled } = await uploadedRemote(root, runtime, projectRoot);
  const ref = `devices/${String(enabled.deviceId)}/main`;
  const commit = (await execa('git', ['--git-dir', remote, 'rev-parse', ref])).stdout;

  const siblingDevice = 'dev_00000000-0000-4000-8000-000000000000';
  const external = join(root, 'sibling-checkout');
  await execa('git', ['clone', '--quiet', '--no-checkout', remote, external]);
  await execa('git', ['-C', external, 'checkout', '--quiet', '-B', 'main', `origin/${ref}`]);
  writeFileSync(join(external, 'sibling-marker'), 'other device content\n');
  await execa('git', ['-C', external, 'add', 'sibling-marker']);
  await execa('git', [
    '-C',
    external,
    '-c',
    'user.name=Sibling Device',
    '-c',
    'user.email=sibling@localhost',
    'commit',
    '--quiet',
    '-m',
    'sibling device snapshot',
  ]);
  await execa('git', [
    '-C',
    external,
    'push',
    'origin',
    `HEAD:refs/heads/devices/${siblingDevice}/main`,
  ]);

  const traceFile = join(root, 'fetch-trace.log');
  runtime.env.GIT_TRACE_PACKET = traceFile;
  const inspected = materializeGitBackup(runtime, {
    remoteUrl: remote,
    deviceId: String(enabled.deviceId),
  });
  delete runtime.env.GIT_TRACE_PACKET;
  expect(inspected.manifest.project.projectId).toBe(String(enabled.projectId));
  expect(readdirSync(inspected.root).sort()).toEqual(['manifest.json', 'resources']);
  expect(leftoverClaims(runtime)).toEqual([]);

  const trace = readFileSync(traceFile, 'utf8');
  const wants = [
    ...new Set(
      trace
        .split('\n')
        .filter((line) => line.includes('fetch> want'))
        .map((line) => /want ([a-f0-9]{40,64})/.exec(line)?.[1])
        .filter((sha): sha is string => Boolean(sha)),
    ),
  ];
  expect(wants).toEqual([commit]);
  expect(trace).toContain('fetch> deepen 1');
});

test('a failed fetch never deletes a target published by another claim', async () => {
  const { root, runtime, projectRoot } = fixture();
  const { remote, enabled } = await uploadedRemote(root, runtime, projectRoot);
  const goodBundle = join(root, 'good-bundle');
  exportProjectBackup({ runtime, projectRoot, output: goodBundle });

  expect(() =>
    materializeGitBackup(
      runtime,
      { remoteUrl: remote, deviceId: String(enabled.deviceId) },
      {
        beforePublish: (target) => {
          mkdirSync(target, { recursive: true });
          cpSync(join(goodBundle, 'manifest.json'), join(target, 'manifest.json'));
          cpSync(join(goodBundle, 'resources'), join(target, 'resources'), { recursive: true });
          throw new Error('injected concurrent publication');
        },
      },
    ),
  ).toThrow(/injected concurrent publication/);

  const ref = `devices/${String(enabled.deviceId)}/main`;
  const commit = execFileSync('git', ['--git-dir', remote, 'rev-parse', ref]).toString().trim();
  const target = join(
    fetchesRoot(runtime),
    createHash('sha256').update(`${remote}\0${ref}\0${commit}`).digest('hex'),
  );
  expect(existsSync(target)).toBe(true);
  expect(() => inspectProjectBackup(target)).not.toThrow();
  expect(leftoverClaims(runtime)).toEqual([]);

  const cached = materializeGitBackup(runtime, {
    remoteUrl: remote,
    deviceId: String(enabled.deviceId),
  });
  expect(cached.root).toBe(target);
});

test('a failed fetch without a concurrent target leaves no claim and stays retryable', async () => {
  const { root, runtime, projectRoot } = fixture();
  const { remote, enabled } = await uploadedRemote(root, runtime, projectRoot);
  expect(() =>
    materializeGitBackup(
      runtime,
      { remoteUrl: remote, deviceId: String(enabled.deviceId) },
      {
        beforePublish: () => {
          throw new Error('injected fetch failure');
        },
      },
    ),
  ).toThrow(/injected fetch failure/);
  expect(leftoverClaims(runtime)).toEqual([]);
  const entries = readdirSync(fetchesRoot(runtime));
  expect(entries.every((entry) => entry === 'empty-hooks')).toBe(true);

  const inspected = materializeGitBackup(runtime, {
    remoteUrl: remote,
    deviceId: String(enabled.deviceId),
  });
  expect(inspected.manifest.project.projectId).toBe(String(enabled.projectId));
  expect(leftoverClaims(runtime)).toEqual([]);
  expect(readdirSync(fetchesRoot(runtime)).sort()).toEqual(
    ['empty-hooks', basename(inspected.root)].sort(),
  );
});

test('a failed fetch exits without serving stale cache or damaging the published cache', async () => {
  const { root, runtime, projectRoot } = fixture();
  const { remote, enabled } = await uploadedRemote(root, runtime, projectRoot);
  const first = materializeGitBackup(runtime, {
    remoteUrl: remote,
    deviceId: String(enabled.deviceId),
  });
  rmSync(remote, { recursive: true, force: true });
  expect(() =>
    materializeGitBackup(runtime, {
      remoteUrl: remote,
      deviceId: String(enabled.deviceId),
    }),
  ).toThrow(/git|repository|fetch/i);
  expect(existsSync(first.root)).toBe(true);
  expect(inspectProjectBackup(first.root).manifest.bundleDigest).toBe(first.manifest.bundleDigest);
  expect(leftoverClaims(runtime)).toEqual([]);
});

test('a ref advance between resolution and fetch never publishes under the wrong key', async () => {
  const { root, runtime, projectRoot, document } = fixture();
  const { remote, enabled } = await uploadedRemote(root, runtime, projectRoot);
  const deviceId = String(enabled.deviceId);
  const ref = `devices/${deviceId}/main`;
  const first = materializeGitBackup(runtime, { remoteUrl: remote, deviceId });

  const external = join(root, 'race-checkout');
  await execa('git', ['clone', '--quiet', '--no-checkout', remote, external]);
  await execa('git', ['-C', external, 'checkout', '--quiet', '-B', 'main', `origin/${ref}`]);
  const applyBundle = async (bundle: string, message: string) => {
    rmSync(join(external, 'manifest.json'), { force: true });
    rmSync(join(external, 'resources'), { recursive: true, force: true });
    cpSync(join(bundle, 'manifest.json'), join(external, 'manifest.json'));
    cpSync(join(bundle, 'resources'), join(external, 'resources'), { recursive: true });
    await execa('git', ['-C', external, 'add', '-A']);
    await execa('git', [
      '-C',
      external,
      '-c',
      'user.name=Race Writer',
      '-c',
      'user.email=race@localhost',
      'commit',
      '--quiet',
      '-m',
      message,
    ]);
  };

  writeFileSync(document, backupGitMemoryDocument('Git backup finding', 'Version two.'));
  const bundleB = join(root, 'bundle-b');
  exportProjectBackup({ runtime, projectRoot, output: bundleB });
  await applyBundle(bundleB, 'advance to B');
  await execa('git', ['-C', external, 'push', 'origin', `HEAD:refs/heads/${ref}`]);

  writeFileSync(document, backupGitMemoryDocument('Git backup finding', 'Version three.'));
  const bundleC = join(root, 'bundle-c');
  const manifestC = exportProjectBackup({ runtime, projectRoot, output: bundleC });
  await applyBundle(bundleC, 'advance to C');

  const key = (commit: string) =>
    join(
      fetchesRoot(runtime),
      createHash('sha256').update(`${remote}\0${ref}\0${commit}`).digest('hex'),
    );
  const commitB = execFileSync('git', ['--git-dir', remote, 'rev-parse', ref]).toString().trim();

  expect(() =>
    materializeGitBackup(
      runtime,
      { remoteUrl: remote, deviceId },
      {
        beforeFetch: () => {
          execFileSync('git', ['-C', external, 'push', 'origin', `HEAD:refs/heads/${ref}`]);
        },
      },
    ),
  ).toThrow(/changed during fetch/i);
  expect(existsSync(key(commitB))).toBe(false);
  expect(existsSync(first.root)).toBe(true);
  expect(inspectProjectBackup(first.root).manifest.bundleDigest).toBe(first.manifest.bundleDigest);
  expect(leftoverClaims(runtime)).toEqual([]);

  const commitC = execFileSync('git', ['--git-dir', remote, 'rev-parse', ref]).toString().trim();
  const resolved = materializeGitBackup(runtime, { remoteUrl: remote, deviceId });
  expect(resolved.root).toBe(key(commitC));
  expect(resolved.manifest.bundleDigest).toBe(manifestC.bundleDigest);
  expect(
    readFileSync(join(resolved.root, 'resources', 'distilled', 'example.md'), 'utf8'),
  ).toContain('Version three.');
});

test('materialization rejects an invalid device identity before any git work', () => {
  const { runtime } = fixture();
  expect(() =>
    materializeGitBackup(runtime, { remoteUrl: '/nonexistent-remote', deviceId: 'bogus-device' }),
  ).toThrow(/Invalid Git backup device identity/);
});

test('materialization fails closed when the device ref does not exist', async () => {
  const { root, runtime, projectRoot } = fixture();
  const { remote } = await uploadedRemote(root, runtime, projectRoot);
  expect(() =>
    materializeGitBackup(runtime, {
      remoteUrl: remote,
      deviceId: 'dev_00000000-0000-4000-8000-000000000000',
    }),
  ).toThrow(/Git backup device ref does not exist/);
  expect(leftoverClaims(runtime)).toEqual([]);
});

test('a target published between resolution and lock is served without a second fetch', async () => {
  const { root, runtime, projectRoot } = fixture();
  const { remote, enabled } = await uploadedRemote(root, runtime, projectRoot);
  const goodBundle = join(root, 'good-bundle');
  exportProjectBackup({ runtime, projectRoot, output: goodBundle });
  const ref = `devices/${String(enabled.deviceId)}/main`;
  const commit = execFileSync('git', ['--git-dir', remote, 'rev-parse', ref]).toString().trim();
  const target = join(
    fetchesRoot(runtime),
    createHash('sha256').update(`${remote}\0${ref}\0${commit}`).digest('hex'),
  );

  const inspected = materializeGitBackup(
    runtime,
    { remoteUrl: remote, deviceId: String(enabled.deviceId) },
    {
      beforeFetch: () => {
        mkdirSync(target, { recursive: true });
        cpSync(join(goodBundle, 'manifest.json'), join(target, 'manifest.json'));
        cpSync(join(goodBundle, 'resources'), join(target, 'resources'), { recursive: true });
      },
    },
  );
  expect(inspected.root).toBe(target);
  expect(leftoverClaims(runtime)).toEqual([]);
});

test('a rename collision with a concurrently published target serves the existing entry', async () => {
  const { root, runtime, projectRoot } = fixture();
  const { remote, enabled } = await uploadedRemote(root, runtime, projectRoot);
  const goodBundle = join(root, 'good-bundle');
  exportProjectBackup({ runtime, projectRoot, output: goodBundle });
  const ref = `devices/${String(enabled.deviceId)}/main`;
  const commit = execFileSync('git', ['--git-dir', remote, 'rev-parse', ref]).toString().trim();
  const target = join(
    fetchesRoot(runtime),
    createHash('sha256').update(`${remote}\0${ref}\0${commit}`).digest('hex'),
  );

  const inspected = materializeGitBackup(
    runtime,
    { remoteUrl: remote, deviceId: String(enabled.deviceId) },
    {
      beforePublish: () => {
        mkdirSync(target, { recursive: true });
        cpSync(join(goodBundle, 'manifest.json'), join(target, 'manifest.json'));
        cpSync(join(goodBundle, 'resources'), join(target, 'resources'), { recursive: true });
      },
    },
  );
  expect(inspected.root).toBe(target);
  expect(inspectProjectBackup(target).manifest.bundleDigest).toBe(
    JSON.parse(readFileSync(join(goodBundle, 'manifest.json'), 'utf8')).bundleDigest,
  );
  expect(leftoverClaims(runtime)).toEqual([]);
});

test('a corrupt remote bundle is never left behind as a published cache entry', async () => {
  const { root, runtime, projectRoot } = fixture();
  const { remote, enabled } = await uploadedRemote(root, runtime, projectRoot);
  const ref = `devices/${String(enabled.deviceId)}/main`;
  const external = join(root, 'corrupt-fetch-checkout');
  await execa('git', ['clone', '--quiet', '--no-checkout', remote, external]);
  await execa('git', ['-C', external, 'checkout', '--quiet', '-B', 'main', `origin/${ref}`]);
  writeFileSync(join(external, 'resources', 'distilled', 'example.md'), 'corrupted bytes\n');
  await execa('git', ['-C', external, 'add', '-A']);
  await execa('git', [
    '-C',
    external,
    '-c',
    'user.name=Corrupt Writer',
    '-c',
    'user.email=corrupt@localhost',
    'commit',
    '--quiet',
    '-m',
    'corrupt resource',
  ]);
  await execa('git', ['-C', external, 'push', 'origin', `HEAD:refs/heads/${ref}`]);

  expect(() =>
    materializeGitBackup(runtime, { remoteUrl: remote, deviceId: String(enabled.deviceId) }),
  ).toThrow(/digest/i);
  expect(readdirSync(fetchesRoot(runtime))).toEqual(['empty-hooks']);
  expect(leftoverClaims(runtime)).toEqual([]);
});
