import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ValueFixture } from '../../scripts/evaluation/value/value-contract-types.js';
import { harnessSeedSteps } from '../../scripts/evaluation/value/value-seed.js';
import { readPreparedHead } from '../../scripts/release/release-checkout.js';
import { publishArguments, releaseOptions } from '../../scripts/release/release-publish-options.js';

const repositoryRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..');

function coverReleaseCheckout(): void {
  const head = 'a'.repeat(40);
  assert.equal(
    readPreparedHead(() => ({ status: 0, stdout: `${head}\n` })),
    head,
  );
  assert.equal(
    readPreparedHead(() => ({ status: 0, stdout: 'b'.repeat(64) })),
    'b'.repeat(64),
  );
  assert.throws(() => readPreparedHead(() => ({ status: 1, stderr: 'fatal' })), /Could not bind/i);
  assert.throws(
    () => readPreparedHead(() => ({ status: 0, stdout: 'not-a-sha' })),
    /invalid commit/i,
  );
  assert.throws(() => readPreparedHead(() => ({ status: 0, error: new Error('boom') })), /boom/i);
}

function coverReleasePublishOptions(): void {
  assert.deepEqual(publishArguments({}), []);
  assert.deepEqual(
    publishArguments({ dryRun: true, provenance: true, tag: 'next', access: 'public' }),
    ['--dry-run', '--provenance', '--tag', 'next', '--access', 'public'],
  );
  assert.equal(
    releaseOptions(['--package-artifact', 'candidate.tgz']).packageArtifact,
    'candidate.tgz',
  );
  assert.throws(
    () => releaseOptions(['--package-artifact', 'a.tgz', '--package-artifact', 'b.tgz']),
    /only be specified once/i,
  );
  assert.throws(() => releaseOptions(['--unknown-flag']), /unknown option/i);
}

function coverValueSeedProfile(): void {
  const fixture = {
    id: 'profile-fixture',
    kind: 'seeded-profile',
    description: "entry communication.ordering: 'risk-first'",
  } as unknown as ValueFixture;
  const steps = harnessSeedSteps(fixture, '/repo');
  assert.ok(steps);
  assert.equal(steps?.[0]?.payload?.key, 'communication.ordering');
  assert.equal(steps?.[0]?.payload?.conclusion, 'risk-first');
  const invalid = { ...fixture, description: 'no entry here' } as unknown as ValueFixture;
  assert.equal(harnessSeedSteps(invalid, '/repo'), null);
}

function coverPullRequestCli(): void {
  const entry = join(repositoryRoot, 'scripts/evaluation/contracts/pr-contract.ts');
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-c8-pr-'));
  try {
    const validEvent = join(root, 'valid.json');
    writeFileSync(
      validEvent,
      JSON.stringify({
        pull_request: {
          title: 'feat(search): add index',
          body: [
            '## Summary / 变更说明',
            'Closes #12',
            '## Related Issue / 关联 Issue',
            '## Verification / 验证',
            '## Checklist / 检查清单',
          ].join('\n'),
          head: { ref: 'feat/12-indexed-search' },
        },
      }),
    );
    const passed = spawnSync(process.execPath, ['--import', 'tsx', entry], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_EVENT_PATH: validEvent },
    });
    assert.equal(passed.status, 0, passed.stderr);
    assert.match(passed.stdout, /PR contract passed/);
    const invalidEvent = join(root, 'invalid.json');
    writeFileSync(
      invalidEvent,
      JSON.stringify({ pull_request: { title: 'nope', body: '', head: {} } }),
    );
    const failed = spawnSync(process.execPath, ['--import', 'tsx', entry], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_EVENT_PATH: invalidEvent },
    });
    assert.equal(failed.status, 1);
    const missing = spawnSync(process.execPath, ['--import', 'tsx', entry], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_EVENT_PATH: '' },
    });
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /GITHUB_EVENT_PATH is required/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function coverReleaseValueSupport(): void {
  coverReleaseCheckout();
  coverReleasePublishOptions();
  coverValueSeedProfile();
  coverPullRequestCli();
}
