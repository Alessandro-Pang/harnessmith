import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execa } from 'execa';
import { afterEach, expect, test } from 'vitest';
import { runCli } from '../cli.js';
import { materializeGitBackup } from '../lib/backup/git/git-backup-fetch.js';
import {
  cleanupBackupGitRoots,
  backupGitCommand as command,
  backupGitFixture as fixture,
  backupGitMemoryDocument as memoryDocument,
} from './helpers/backup-git.js';
import { capturedIo } from './helpers/harness.js';

afterEach(cleanupBackupGitRoots);

test('remote configuration rejects credentials, fragments, queries, and unsafe schemes', () => {
  const { runtime, projectRoot } = fixture();
  const invalid = [
    `https://${['user', 'token'].join(':')}@example.com/project.git`,
    'https://example.com/project.git?token=secret',
    'https://example.com/project.git#fragment',
    'ext::git --upload-pack=custom',
    '-upload-pack=custom',
  ];
  for (const remote of invalid) {
    expect(() =>
      command(runtime, ['backup', 'remote', 'set', remote, '--project', projectRoot, '--json']),
    ).toThrow(/remote|url|credentials|unknown option/i);
  }
  expect(existsSync(join(runtime.stateRoot, 'project-backup', 'git'))).toBe(false);
});

test('secret scanning prevents any remote ref from being created', async () => {
  const { root, runtime, projectRoot, document } = fixture();
  const remote = join(root, 'secret-backup.git');
  await execa('git', ['init', '--bare', remote]);
  command(runtime, ['backup', 'remote', 'set', remote, '--project', projectRoot, '--json']);
  command(runtime, ['backup', 'enable', '--project', projectRoot, '--json']);
  writeFileSync(
    document,
    memoryDocument(
      'Sensitive finding',
      'Authorization: Bearer ghp_abcdefghijklmnopqrstuvwxyz123456',
    ),
  );

  expect(() => command(runtime, ['backup', 'run', '--project', projectRoot, '--json'])).toThrow(
    /secret/i,
  );
  await expect(execa('git', ['--git-dir', remote, 'show-ref'])).rejects.toMatchObject({
    exitCode: 1,
  });
  const status = command(runtime, ['backup', 'status', '--project', projectRoot, '--json']);
  expect(status.lastAttempt).toMatchObject({ outcome: 'validation-failed', stage: 'snapshot' });
});

test('backup bytes do not depend on global ignore, CRLF, or signing configuration', async () => {
  const { root, runtime, projectRoot, document } = fixture();
  const remote = join(root, 'isolated-backup.git');
  await execa('git', ['init', '--bare', remote]);
  const excludes = join(root, 'global-ignore');
  writeFileSync(excludes, '*\n');
  const config = join(root, 'gitconfig');
  writeFileSync(
    config,
    `[core]\nexcludesFile = ${excludes}\nautocrlf = true\n[commit]\ngpgsign = true\n`,
  );
  runtime.env.GIT_CONFIG_GLOBAL = config;
  runtime.env.GIT_CONFIG_NOSYSTEM = '1';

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
  const uploaded = await execa(
    'git',
    ['--git-dir', remote, 'show', `${ref}:resources/distilled/example.md`],
    { stripFinalNewline: false },
  );
  expect(uploaded.stdout).toBe(readFileSync(document, 'utf8'));
});

test('automatic full backup requires the same explicit sensitive consent as export', async () => {
  const { root, runtime, projectRoot } = fixture();
  const remote = join(root, 'full-backup.git');
  await execa('git', ['init', '--bare', remote]);
  expect(
    runCli(
      [
        'memory',
        'capture-input',
        projectRoot,
        '--title',
        'Authorized original input',
        '--content',
        'Original history may enter only an explicitly full backup.',
        '--source',
        'chat',
        '--mode',
        'verbatim',
        '--purpose',
        'explicit-retain',
        '--retention',
        'durable',
        '--json',
      ],
      { runtime, io: capturedIo() },
    ),
  ).toBe(0);
  command(runtime, ['backup', 'remote', 'set', remote, '--project', projectRoot, '--json']);
  expect(() =>
    command(runtime, ['backup', 'enable', '--project', projectRoot, '--profile', 'full', '--json']),
  ).toThrow(/include-sensitive|consent/i);
  await expect(execa('git', ['--git-dir', remote, 'show-ref'])).rejects.toMatchObject({
    exitCode: 1,
  });

  const enabled = command(runtime, [
    'backup',
    'enable',
    '--project',
    projectRoot,
    '--profile',
    'full',
    '--include-sensitive',
    '--json',
  ]);
  command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  const manifest = JSON.parse(
    (
      await execa('git', [
        '--git-dir',
        remote,
        'show',
        `devices/${String(enabled.deviceId)}/main:manifest.json`,
      ])
    ).stdout,
  ) as { contentClasses: string[] };
  expect(manifest.contentClasses).toContain('sensitive-history');
});

test('unchanged never trusts a corrupted remote bundle and rebuilds it', async () => {
  const { root, runtime, projectRoot } = fixture();
  const remote = join(root, 'corrupt-backup.git');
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
  const external = join(root, 'corrupt-checkout');
  await execa('git', ['clone', '--quiet', '--no-checkout', remote, external]);
  await execa('git', ['-C', external, 'checkout', '--quiet', '-B', 'main', `origin/${ref}`]);
  writeFileSync(join(external, 'resources', 'distilled', 'example.md'), 'corrupted\n');
  await execa('git', ['-C', external, 'add', 'resources/distilled/example.md']);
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

  const result = command(runtime, ['backup', 'run', '--project', projectRoot, '--json']);
  expect(result.action).toBe('uploaded');
  expect(() =>
    materializeGitBackup(runtime, { remoteUrl: remote, deviceId: String(enabled.deviceId) }),
  ).not.toThrow();
});

test('remote checkout hooks cannot execute during restore', async () => {
  const { root, runtime, projectRoot } = fixture();
  const remote = join(root, 'hooked-backup.git');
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
  const external = join(root, 'hook-checkout');
  await execa('git', ['clone', '--quiet', '--no-checkout', remote, external]);
  await execa('git', ['-C', external, 'checkout', '--quiet', '-B', 'main', `origin/${ref}`]);
  const sentinel = join(root, 'hook-executed');
  mkdirSync(join(external, 'hooks'), { recursive: true });
  writeFileSync(
    join(external, 'hooks', 'post-checkout'),
    `#!/bin/sh\nprintf executed > "${sentinel}"\n`,
  );
  chmodSync(join(external, 'hooks', 'post-checkout'), 0o755);
  await execa('git', ['-C', external, 'add', '-f', 'hooks/post-checkout']);
  await execa('git', [
    '-C',
    external,
    '-c',
    'user.name=Hook Writer',
    '-c',
    'user.email=hook@localhost',
    'commit',
    '--quiet',
    '-m',
    'add checkout hook',
  ]);
  await execa('git', ['-C', external, 'push', 'origin', `HEAD:refs/heads/${ref}`]);
  const config = join(root, 'hook-gitconfig');
  writeFileSync(config, '[core]\nhooksPath = hooks\n');
  runtime.env.GIT_CONFIG_GLOBAL = config;
  runtime.env.GIT_CONFIG_NOSYSTEM = '1';

  expect(() =>
    materializeGitBackup(runtime, { remoteUrl: remote, deviceId: String(enabled.deviceId) }),
  ).toThrow(/unexpected remote backup entry/i);
  expect(existsSync(sentinel)).toBe(false);
});

test('an extra remote root entry cannot be accepted as unchanged', async () => {
  const { root, runtime, projectRoot } = fixture();
  const remote = join(root, 'extra-entry-backup.git');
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
  const external = join(root, 'extra-entry-checkout');
  await execa('git', ['clone', '--quiet', '--no-checkout', remote, external]);
  await execa('git', ['-C', external, 'checkout', '--quiet', '-B', 'main', `origin/${ref}`]);
  writeFileSync(join(external, '.gitattributes'), '* text=auto\n');
  await execa('git', ['-C', external, 'add', '.gitattributes']);
  await execa('git', [
    '-C',
    external,
    '-c',
    'user.name=Extra Writer',
    '-c',
    'user.email=extra@localhost',
    'commit',
    '--quiet',
    '-m',
    'add root entry',
  ]);
  await execa('git', ['-C', external, 'push', 'origin', `HEAD:refs/heads/${ref}`]);

  expect(() => command(runtime, ['backup', 'run', '--project', projectRoot, '--json'])).toThrow(
    /unexpected remote backup entry/i,
  );
  const status = command(runtime, ['backup', 'status', '--project', projectRoot, '--json']);
  expect(status.lastAttempt).toMatchObject({ outcome: 'validation-failed' });
});
