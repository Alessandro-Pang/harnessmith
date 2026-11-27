import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

test('the Git-only release does not retain WebDAV implementation files', () => {
  assert.equal(existsSync(join(root, 'packages/harness/src/webdav.ts')), false);
  assert.equal(existsSync(join(root, 'packages/harness/src/lib/backup/webdav-provider.ts')), false);
});

test('provider extension decisions preserve a Git-only current scope', () => {
  const adr = readFileSync(join(root, 'docs/adr/0004-webdav-backup-provider.md'), 'utf8');
  assert.match(adr, /本期不实现 WebDAV、OSS、S3 或其他存储 Provider/);
  assert.match(adr, /ProjectBackupManifest/);
  assert.match(adr, /sourceDigest/);
  assert.match(adr, /bundleDigest/);
  assert.match(adr, /独立 ADR/);
  assert.doesNotMatch(adr, /publishWebdavBackup/);
});

test('the package does not ship a WebDAV-only HTTP dependency', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  assert.equal(manifest.dependencies?.got, undefined);
});
