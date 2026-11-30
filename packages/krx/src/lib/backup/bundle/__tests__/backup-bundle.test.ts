import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { UnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { describe, expect, test } from 'vitest';
import {
  bundleFromStorage,
  readJson,
  recordPairResources,
  seedStorageFinding,
  syncFixture,
  writeSyncBundle,
} from '../../../../__tests__/helpers/backup-sync.js';
import { assertMode } from '../../../../__tests__/helpers/harness.js';
import { centralProjectMemoryRoot } from '../../../memory/project/central-store.js';
import { readProjectBinding } from '../../../memory/project/project-registry-files.js';
import {
  backupBundleDigest,
  backupSourceDigest,
  inspectProjectBackup,
  type ProjectBackupManifest,
} from '../backup-contract.js';
import { exportProjectBackup } from '../backup-export.js';

describe('schema 2 project backup bundle', () => {
  test('exports canonical record pairs from SQLite, never the database itself', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    const seeded = seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    const manifest = bundleFromStorage(runtime, sourceRoot, bundleRoot);
    expect(manifest.schemaVersion).toBe(2);
    expect(manifest.scope).toBe('project');
    expect(manifest.contentClasses).toEqual(['durable']);
    const paths = manifest.resources.map((resource) => resource.path).sort();
    expect(paths).toEqual([
      `content/${seeded.bodyPath.split('/')[1]}/${seeded.memoryId}.md`,
      `records/${seeded.bodyPath.split('/')[1]}/${seeded.memoryId}.json`,
    ]);
    for (const forbidden of ['metadata.sqlite', 'metadata.sqlite-wal', 'metadata.sqlite-shm']) {
      expect(paths.some((path) => path.includes(forbidden))).toBe(false);
    }
    const inspected = inspectProjectBackup(bundleRoot);
    expect(inspected.manifest.bundleDigest).toBe(manifest.bundleDigest);
    const metadataResource = inspected.resources.find((resource) =>
      resource.path.startsWith('records/'),
    );
    const metadata = JSON.parse(metadataResource?.content ?? '{}');
    expect(metadata.contentDigest).toBe(seeded.contentDigest);
    expect(metadata.revision).toBeUndefined();
    expect(metadata.memoryId).toBe(seeded.memoryId);
    assertMode(join(bundleRoot, 'manifest.json'), 0o600);
  });

  test('durable profile excludes sensitive history; full requires explicit consent', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot);
    seedStorageFinding(
      runtime,
      sourceRoot,
      { kind: 'input', type: 'input', title: 'Private input' },
      '# 结论\n\nSensitive input body.\n',
    );
    const durable = bundleFromStorage(runtime, sourceRoot, join(root, 'durable'));
    expect(durable.contentClasses).toEqual(['durable']);
    expect(() =>
      exportProjectBackup({
        runtime,
        projectRoot: sourceRoot,
        output: join(root, 'full-no-consent'),
        profile: 'full',
      }),
    ).toThrow(/--include-sensitive/);
    const full = bundleFromStorage(runtime, sourceRoot, join(root, 'full'), {
      profile: 'full',
      includeSensitive: true,
    });
    expect(full.contentClasses).toContain('sensitive-history');
    expect(full.resources.length).toBeGreaterThan(durable.resources.length);
  });

  test('closed distilled history exports as closed-history with its metadata pair', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot, { status: 'archived', title: 'Archived finding' });
    const manifest = bundleFromStorage(runtime, sourceRoot, join(root, 'bundle'));
    expect(manifest.contentClasses).toEqual(['closed-history']);
    const inspected = inspectProjectBackup(join(root, 'bundle'));
    expect(inspected.resources.every((resource) => resource.role === 'closed-history')).toBe(true);
  });

  test('export is create-only and refuses output inside the memory root', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    bundleFromStorage(runtime, sourceRoot, bundleRoot);
    expect(() => bundleFromStorage(runtime, sourceRoot, bundleRoot)).toThrow(/already exists/);
    const binding = readProjectBinding(runtime.stateRoot, sourceRoot);
    if (!binding) throw new Error('Expected a binding');
    const memoryRoot = centralProjectMemoryRoot(runtime, binding.projectId);
    expect(() =>
      exportProjectBackup({
        runtime,
        projectRoot: sourceRoot,
        output: join(memoryRoot, 'bundle-inside'),
      }),
    ).toThrow(/outside the memory root/);
  });

  test('failed inspect rolls the bundle back completely', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot);
    const bundleRoot = join(root, 'bundle');
    expect(() =>
      exportProjectBackup({
        runtime,
        projectRoot: sourceRoot,
        output: bundleRoot,
        beforePublish: (target) => {
          // Corrupt a resource after write but before the final inspect.
          const manifest = readJson<ProjectBackupManifest>(join(target, 'manifest.json'));
          const record = manifest.resources.find((resource) =>
            resource.path.startsWith('records/'),
          );
          if (!record) throw new Error('Expected a record resource');
          writeFileSync(join(target, 'resources', ...record.path.split('/')), '{}\n');
        },
      }),
    ).toThrow();
    expect(existsSync(bundleRoot)).toBe(false);
  });

  test('project backup never implicitly includes global data', () => {
    const { runtime, sourceRoot, root } = syncFixture();
    seedStorageFinding(runtime, sourceRoot);
    const manifest = bundleFromStorage(runtime, sourceRoot, join(root, 'bundle'));
    expect(
      manifest.resources.some(
        (resource) => resource.path.includes('global') || resource.role === 'profile',
      ),
    ).toBe(false);
  });
});

describe('schema 2 bundle inspection negatives', () => {
  test('rejects schema 1 manifests with the stable unsupported-schema contract', () => {
    const { root } = syncFixture();
    const bundleRoot = join(root, 'legacy-bundle');
    writeSyncBundle(bundleRoot, []);
    const manifestPath = join(bundleRoot, 'manifest.json');
    const manifest = readJson<Record<string, unknown>>(manifestPath);
    manifest.schemaVersion = 1;
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    expect(() => inspectProjectBackup(bundleRoot)).toThrow(UnsupportedSchemaError);
    expect(() => inspectProjectBackup(bundleRoot)).toThrow(
      /Unsupported schema for Project backup manifest: found 1, expected 2/,
    );
  });

  test('rejects a record pair missing its body or metadata', () => {
    const { root } = syncFixture();
    const namespace = 'global';
    const memoryId = 'mem_0123456789abcdef0123456789abcdef';
    const pair = recordPairResources(namespace, memoryId);
    const onlyMetadata = join(root, 'only-metadata');
    writeSyncBundle(onlyMetadata, [pair[0]], { scope: 'global' });
    expect(() => inspectProjectBackup(onlyMetadata)).toThrow(/pair/i);
    const onlyBody = join(root, 'only-body');
    writeSyncBundle(onlyBody, [pair[1]], { scope: 'global' });
    expect(() => inspectProjectBackup(onlyBody)).toThrow(/pair/i);
  });

  test('rejects content digest drift and non-canonical metadata', () => {
    const { root } = syncFixture();
    const namespace = 'global';
    const memoryId = 'mem_0123456789abcdef0123456789abcdef';
    const pair = recordPairResources(namespace, memoryId);
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, pair, { scope: 'global' });
    const metadataPath = join(bundleRoot, 'resources', ...pair[0].path.split('/'));
    const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'));
    metadata.title = 'Tampered title';
    writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`);
    // Reseal the resource sha so only the content digest check can catch it.
    const manifestPath = join(bundleRoot, 'manifest.json');
    const manifest = readJson<ProjectBackupManifest>(manifestPath);
    const resource = manifest.resources.find((entry) => entry.path === pair[0].path);
    if (!resource) throw new Error('Expected metadata resource');
    const content = readFileSync(metadataPath, 'utf8');
    resource.sha256 = `sha256:${createHash('sha256').update(content).digest('hex')}`;
    resource.bytes = Buffer.byteLength(content);
    manifest.sourceDigest = backupSourceDigest(manifest.resources);
    manifest.bundleDigest = backupBundleDigest(manifest);
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    expect(() => inspectProjectBackup(bundleRoot)).toThrow(/canonical|digest/i);
  });

  test('rejects symlinks, hardlinks and unexpected entries', () => {
    const { root } = syncFixture();
    const namespace = 'global';
    const memoryId = 'mem_0123456789abcdef0123456789abcdef';
    const pair = recordPairResources(namespace, memoryId);
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, pair, { scope: 'global' });
    symlinkSync(
      join(bundleRoot, 'resources', ...pair[1].path.split('/')),
      join(bundleRoot, 'resources', 'content', 'global', 'link.md'),
    );
    expect(() => inspectProjectBackup(bundleRoot)).toThrow();
    rmSync(join(bundleRoot, 'resources', 'content', 'global', 'link.md'));
    writeFileSync(join(bundleRoot, 'unexpected.txt'), 'x');
    expect(() => inspectProjectBackup(bundleRoot)).toThrow(/Unexpected backup entry/);
  });

  test('rejects high-confidence secrets in resource content', () => {
    const { root } = syncFixture();
    const bundleRoot = join(root, 'bundle');
    const secret = 'AKIAIOSFODNN7EXAMPLE';
    const memoryId = 'mem_0123456789abcdef0123456789abcdef';
    const pair = recordPairResources(
      'global',
      memoryId,
      { kind: 'input', type: 'input' },
      `# 结论\n\naws_key=${secret}\n`,
    );
    writeSyncBundle(bundleRoot, pair, { scope: 'global' });
    expect(() => inspectProjectBackup(bundleRoot)).toThrow(/secret/i);
  });

  test('rejects duplicate identities and case-variant path collisions', () => {
    const { root } = syncFixture();
    const namespace = 'global';
    const memoryId = 'mem_0123456789abcdef0123456789abcdef';
    const pair = recordPairResources(namespace, memoryId);
    const bundleRoot = join(root, 'bundle');
    const duplicated = [...pair, { ...pair[0], path: pair[0].path.replace('.json', '.JSON') }];
    writeSyncBundle(bundleRoot, duplicated, { scope: 'global' });
    expect(() => inspectProjectBackup(bundleRoot)).toThrow(/Duplicate|role/i);
  });
});
