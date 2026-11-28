import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { sha256Prefixed as sha256Text } from '@harnessmith/shared/text/sha256';
import { describe, expect, test } from 'vitest';
import {
  applyProjectBackupSync,
  planProjectBackupSync,
  readSyncBase,
  readSyncJournal,
} from '../lib/backup/sync/index.js';
import {
  bindSyncTarget,
  evidenceVariant,
  readJson,
  seedFinding,
  syncFixture,
  writeSyncBundle,
} from './helpers/backup-sync.js';

const bom = '\uFEFF';

function stagingResource(stateRoot: string, proposalId: string, path: string): Buffer {
  return readFileSync(
    join(
      stateRoot,
      'project-backup',
      'sync',
      'staging',
      proposalId.replace('sha256:', ''),
      'resources',
      path,
    ),
  );
}

function preImageRoot(stateRoot: string, proposalId: string): string {
  return join(stateRoot, 'project-backup', 'sync', 'pre-images', proposalId.replace('sha256:', ''));
}

describe('backup sync BOM byte fidelity', () => {
  test('applies a BOM-prefixed bundle and preserves raw staging bytes', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const path = `distilled/${basename(finding.path)}`;
    const text = readFileSync(finding.path, 'utf8');
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, [{ path, content: bom + text }]);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([]);
    expect(proposal.resources[0]?.sourceDigest).toBe(sha256Text(bom + text));

    const result = applyProjectBackupSync({
      runtime,
      bundleRoot,
      projectRoot: targetRoot,
      proposalId: proposal.proposalId,
    });
    expect(result.appliedPaths).toEqual([path]);
    expect(result.status).toBe('complete');
    // Staging keeps the exact bundle bytes, including the BOM.
    expect(stagingResource(runtime.stateRoot, proposal.proposalId, path)).toEqual(
      Buffer.from(bom + text, 'utf8'),
    );
    // Memory targets hold the canonical text the shared validated writer accepts.
    expect(readFileSync(join(targetMemoryRoot, path))).toEqual(Buffer.from(text, 'utf8'));
    expect(readSyncJournal(runtime.stateRoot, proposal.proposalId)?.status).toBe('complete');
    expect(readSyncBase(runtime.stateRoot, targetRoot)?.entries[path]?.sha256).toBe(
      sha256Text(bom + text),
    );
  });

  test('fast-forwards a BOM-bearing local document with a byte-exact pre-image', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const path = `distilled/${basename(finding.path)}`;
    const text = readFileSync(finding.path, 'utf8');
    // The existing local document carries real BOM bytes (EF BB BF) in its
    // body; a leading BOM is rejected by the shared memory contract itself.
    const localText = `${text.trimEnd()}\n- BOM\uFEFFmarker evidence.\n`;
    const firstBundle = join(root, 'bundle-v1');
    const firstManifest = writeSyncBundle(firstBundle, [{ path, content: localText }]);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, firstBundle);
    const target = join(targetMemoryRoot, path);
    mkdirSync(join(targetMemoryRoot, 'distilled'), { recursive: true });
    writeFileSync(target, Buffer.from(localText, 'utf8'));

    const first = planProjectBackupSync({
      runtime,
      bundleRoot: firstBundle,
      projectRoot: targetRoot,
    });
    expect(first.conflicts).toEqual([]);
    expect(first.resources[0]?.action).toBe('already-present');
    applyProjectBackupSync({
      runtime,
      bundleRoot: firstBundle,
      projectRoot: targetRoot,
      proposalId: first.proposalId,
    });
    expect(readFileSync(target)).toEqual(Buffer.from(localText, 'utf8'));
    expect(readSyncBase(runtime.stateRoot, targetRoot)?.entries[path]?.sha256).toBe(
      sha256Text(localText),
    );

    const updatedText = evidenceVariant(localText, 'BOM fast-forward evidence.');
    const secondBundle = join(root, 'bundle-v2');
    writeSyncBundle(secondBundle, [{ path, content: bom + updatedText }], {
      projectId: firstManifest.project.projectId,
    });
    const second = planProjectBackupSync({
      runtime,
      bundleRoot: secondBundle,
      projectRoot: targetRoot,
    });
    expect(second.conflicts).toEqual([]);
    expect(second.resources[0]?.action).toBe('update-fast-forward');
    applyProjectBackupSync({
      runtime,
      bundleRoot: secondBundle,
      projectRoot: targetRoot,
      proposalId: second.proposalId,
    });

    // The pre-image must be byte-exact, BOM bytes included.
    expect(
      readFileSync(join(preImageRoot(runtime.stateRoot, second.proposalId), 'files', path)),
    ).toEqual(Buffer.from(localText, 'utf8'));
    const manifest = readJson<Array<{ path: string; exists: boolean; sha256: string | null }>>(
      join(preImageRoot(runtime.stateRoot, second.proposalId), 'pre-images.json'),
    );
    expect(manifest).toEqual([
      expect.objectContaining({ path, exists: true, sha256: sha256Text(localText) }),
    ]);
    // Staging keeps the exact bundle bytes, leading BOM included.
    expect(stagingResource(runtime.stateRoot, second.proposalId, path)).toEqual(
      Buffer.from(bom + updatedText, 'utf8'),
    );
    expect(readFileSync(target)).toEqual(Buffer.from(updatedText, 'utf8'));
    expect(readSyncBase(runtime.stateRoot, targetRoot)?.entries[path]?.sha256).toBe(
      sha256Text(bom + updatedText),
    );
  });

  test('a leading-BOM local document fails closed before any sync write', () => {
    const { root, runtime, sourceRoot, targetRoot } = syncFixture();
    const finding = seedFinding(runtime, sourceRoot);
    const path = `distilled/${basename(finding.path)}`;
    const text = readFileSync(finding.path, 'utf8');
    const bundleRoot = join(root, 'bundle');
    writeSyncBundle(bundleRoot, [{ path, content: bom + text }]);
    const targetMemoryRoot = bindSyncTarget(runtime, targetRoot, bundleRoot);
    const target = join(targetMemoryRoot, path);
    mkdirSync(join(targetMemoryRoot, 'distilled'), { recursive: true });
    writeFileSync(target, Buffer.from(bom + text, 'utf8'));
    const proposal = planProjectBackupSync({ runtime, bundleRoot, projectRoot: targetRoot });
    expect(proposal.conflicts).toEqual([]);
    expect(proposal.resources[0]?.action).toBe('already-present');
    expect(() =>
      applyProjectBackupSync({
        runtime,
        bundleRoot,
        projectRoot: targetRoot,
        proposalId: proposal.proposalId,
      }),
    ).toThrow(/preflight|memory check/i);
    expect(readFileSync(target)).toEqual(Buffer.from(bom + text, 'utf8'));
    expect(readSyncBase(runtime.stateRoot, targetRoot)).toBeUndefined();
  });
});
