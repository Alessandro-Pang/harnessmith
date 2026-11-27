import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { runGit } from '../lib/filesystem/run-git.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('runGit uses an explicitly isolated environment', () => {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-run-git-env-'));
  roots.push(root);
  const config = join(root, 'gitconfig');
  writeFileSync(config, '[user]\nname = Isolated Backup Identity\n');
  const result = runGit(['-C', root, 'config', '--get', 'user.name'], {
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: config,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_DIR: join(root, 'must-not-redirect'),
    },
  });
  if (!result.ok) throw new Error('Expected Git config read to succeed');
  expect(result.stdout.toString('utf8').trim()).toBe('Isolated Backup Identity');
});
