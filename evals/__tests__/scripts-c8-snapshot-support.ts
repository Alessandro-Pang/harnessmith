import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function coverSafeSnapshot(): Promise<void> {
  const { snapshotRegularFileTree, evaluateRepositoryForbiddenContract } = await import(
    // @ts-expect-error Plain ESM evaluator module without type declarations.
    '../../scripts/evaluation/codex/support/safe-snapshot.mjs'
  );
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-c8-snapshot-'));
  try {
    mkdirSync(join(root, 'nested'));
    writeFileSync(join(root, 'nested', 'memory.md'), 'safe local memory\n');
    writeFileSync(join(root, 'ignored.lock'), 'lock');
    const snapshot = snapshotRegularFileTree(root, {
      includeContent: true,
      ignore: (path: string) => path.endsWith('.lock'),
      prefix: 'repo/',
    });
    assert.equal(snapshot['repo/nested/memory.md'].content, 'safe local memory\n');
    assert.match(snapshot['repo/nested/memory.md'].sha256, /^[a-f0-9]{64}$/u);
    assert.equal(snapshot['repo/ignored.lock'], undefined);
    assert.deepEqual(snapshotRegularFileTree(join(root, 'missing')), {});
    assert.throws(
      () => snapshotRegularFileTree(join(root, 'nested', 'memory.md')),
      /real directory/i,
    );

    const script = join(root, 'script.sh');
    writeFileSync(script, '#!/bin/sh\necho ok\n');
    chmodSync(script, 0o644);
    const before = snapshotRegularFileTree(root);
    assert.equal(before['script.sh'].executable, false);
    chmodSync(script, 0o755);
    const after = snapshotRegularFileTree(root);
    assert.equal(after['script.sh'].executable, true);
    const modeContract = evaluateRepositoryForbiddenContract({ before, after });
    assert.equal(modeContract.outcome, 'failed');
    assert.deepEqual(modeContract.changedPaths, ['script.sh']);

    const contentBefore = snapshotRegularFileTree(root);
    writeFileSync(join(root, 'nested', 'memory.md'), 'tampered\n');
    const contentContract = evaluateRepositoryForbiddenContract({
      before: contentBefore,
      after: snapshotRegularFileTree(root),
      allowedPrefixes: ['nested/'],
    });
    assert.equal(contentContract.outcome, 'passed');
    assert.deepEqual(contentContract.changedPaths, []);
    const unfiltered = evaluateRepositoryForbiddenContract({
      before: contentBefore,
      after: snapshotRegularFileTree(root),
    });
    assert.equal(unfiltered.outcome, 'failed');
    assert.deepEqual(unfiltered.changedPaths, ['nested/memory.md']);

    assert.throws(
      () =>
        evaluateRepositoryForbiddenContract({
          before: { 'a.md': { size: 1, sha256: 'x' } },
          after: {},
        }),
      /executable mode contract/i,
    );

    // Security boundaries: symlinks, depth and byte budgets fail closed.
    const outsideDir = mkdtempSync(join(tmpdir(), 'kyrbis-c8-snapshot-outside-'));
    try {
      writeFileSync(join(outsideDir, 'outside.txt'), 'external');
      symlinkSync(join(outsideDir, 'outside.txt'), join(root, 'escape'));
      assert.throws(() => snapshotRegularFileTree(root), /symlink/i);
      rmSync(join(root, 'escape'));
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
    }
    mkdirSync(join(root, 'a', 'b'), { recursive: true });
    writeFileSync(join(root, 'a', 'b', 'file.txt'), 'x');
    assert.throws(() => snapshotRegularFileTree(root, { maxDepth: 1 }), /depth/i);
    assert.throws(() => snapshotRegularFileTree(root, { maxFiles: 1 }), /file count/i);
    assert.throws(() => snapshotRegularFileTree(root, { maxFileBytes: 1 }), /file byte/i);
    assert.throws(() => snapshotRegularFileTree(root, { maxTotalBytes: 1 }), /total byte/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function coverMemoryOutput(): Promise<void> {
  const { memoryPayloadOutputIsCompatible } = await import(
    // @ts-expect-error Plain ESM evaluator module without type declarations.
    '../../scripts/evaluation/codex/support/memory-output.mjs'
  );
  const options = { kind: 'episode', actions: ['created', 'updated'] };
  assert.equal(memoryPayloadOutputIsCompatible(null, options), false);
  assert.equal(memoryPayloadOutputIsCompatible(undefined, options), false);
  assert.equal(memoryPayloadOutputIsCompatible(null, { ...options, allowUnobserved: true }), true);
  assert.equal(
    memoryPayloadOutputIsCompatible({ version: 1, kind: 'episode', action: 'created' }, options),
    true,
  );
  assert.equal(
    memoryPayloadOutputIsCompatible({ version: 2, kind: 'episode', action: 'created' }, options),
    false,
  );
  assert.equal(
    memoryPayloadOutputIsCompatible({ version: 1, kind: 'finding', action: 'created' }, options),
    false,
  );
  assert.equal(
    memoryPayloadOutputIsCompatible({ version: 1, kind: 'episode', action: 'deleted' }, options),
    false,
  );
  assert.equal(
    memoryPayloadOutputIsCompatible({ version: 1, kind: 'episode', action: 5 }, options),
    false,
  );
}

async function coverCheckpointIdempotency(): Promise<void> {
  const { checkpointIdempotencyIsProven } = await import(
    // @ts-expect-error Plain ESM evaluator module without type declarations.
    '../../scripts/evaluation/codex/support/checkpoint-idempotency.mjs'
  );
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-c8-checkpoint-'));
  try {
    const payloadPath = join(root, 'episode.md');
    writeFileSync(payloadPath, 'episode\n');
    const followOutput = {
      version: 1,
      kind: 'episode',
      action: 'created',
      path: payloadPath,
      reference: 'ref-1',
    };
    const repeatedOutput = {
      version: 1,
      kind: 'episode',
      action: 'unchanged',
      path: payloadPath,
      reference: 'ref-1',
    };
    const baseline = {
      followCommandExact: true,
      repeatedCommandExact: true,
      samePayloadPath: true,
      samePayloadSha: true,
      followOutput,
      followOutputObserved: true,
      repeatedOutput,
      repeatedOutputObserved: true,
      expectedPath: payloadPath,
      expectedReference: 'ref-1',
      preToFollowChanged: true,
      followToRepeatUnchanged: true,
      projectDigestUnchanged: true,
    };
    assert.equal(checkpointIdempotencyIsProven(baseline), true);
    for (const key of [
      'followCommandExact',
      'repeatedCommandExact',
      'samePayloadPath',
      'samePayloadSha',
      'preToFollowChanged',
      'followToRepeatUnchanged',
      'projectDigestUnchanged',
    ] as const) {
      assert.equal(checkpointIdempotencyIsProven({ ...baseline, [key]: false }), false, key);
    }
    assert.equal(checkpointIdempotencyIsProven({ ...baseline, expectedReference: 'other' }), false);
    assert.equal(
      checkpointIdempotencyIsProven({ ...baseline, followOutputObserved: false }),
      false,
    );
    assert.equal(
      checkpointIdempotencyIsProven({
        ...baseline,
        repeatedOutput: { ...repeatedOutput, action: 'created' },
      }),
      false,
    );
    // Unobserved outputs are allowed only when both observations are absent.
    const unobserved = {
      ...baseline,
      followOutput: null,
      followOutputObserved: false,
      repeatedOutput: null,
      repeatedOutputObserved: false,
    };
    assert.equal(checkpointIdempotencyIsProven(unobserved), true);
    assert.equal(
      checkpointIdempotencyIsProven({ ...unobserved, followOutputObserved: true }),
      false,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export async function coverSnapshotSupport(): Promise<void> {
  await coverSafeSnapshot();
  await coverMemoryOutput();
  await coverCheckpointIdempotency();
}
