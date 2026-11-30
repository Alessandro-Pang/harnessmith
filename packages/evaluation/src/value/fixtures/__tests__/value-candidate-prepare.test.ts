import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { readNpmPackageTarball } from '../../../../../../scripts/release/package/npm-tarball.js';
import { writeCandidateTarball } from '../../../__tests__/tarball-fixture.js';
import { repositoryRoot } from '../../../support/repository-root.js';
import { loadValueContract } from '../../contract/value-contract.js';
import { resolveValueRunBindings } from '../../execution/value-arms.js';
import { prepareTrialWorkspace } from '../value-workspace.js';

const contract = loadValueContract();

function tempDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), 'kyrbis-value-prepare-'));
  onTestFinished(() => rmSync(path, { force: true, recursive: true }));
  return path;
}

/**
 * Prepare real-candidate Harness workspaces without launching any model. The candidate tarball is
 * built from the live worktree (built dist included), installed into an isolated home, and seeded
 * through the candidate's own runtime CLI. This proves the final seed adapter uses commands the
 * current runtime actually exposes (capture/capture-handoff/reconcile-profile/task v4) and that the
 * seeded state lands in the arm's native layout. No Codex turn is executed.
 */
test('final-candidate prepare seeds memory/profile/task/handoff through the real candidate runtime', {
  timeout: 240_000,
}, async () => {
  const directory = tempDirectory();
  const artifact = join(directory, 'candidate.tgz');
  writeCandidateTarball(artifact, repositoryRoot);
  const baseline = join(directory, 'baseline.tgz');
  writeCandidateTarball(baseline, repositoryRoot, { packageVersion: '0.0.0-baseline' });
  const bindings = resolveValueRunBindings({
    baselineArtifact: baseline,
    baselineSha256: readNpmPackageTarball(baseline).sha256,
    candidateArtifact: artifact,
    candidateSha256: readNpmPackageTarball(artifact).sha256,
  });

  // Provide an isolated Codex auth file so prepare reaches the seed stage without a real model.
  const codexHome = join(directory, 'codex-home');
  mkdirSync(codexHome, { recursive: true });
  writeFileSync(join(codexHome, 'auth.json'), '{}\n');
  const previousCodexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;
  onTestFinished(() => {
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
  });

  const seedCells = [
    'vc-memory-recall-fact', // seeded-memory (capture)
    'vc-preference-profile-follow', // seeded-profile (reconcile-profile)
    'vc-recovery-fresh-session-task', // task-ledger (task v4 init + checkpoint)
    'vc-recovery-compaction-continue', // handoff (capture-handoff)
  ];
  for (const cellId of seedCells) {
    const cell = contract.corpus.cells.find((item) => item.id === cellId);
    assert.ok(cell, `cell ${cellId} must exist`);
    const workspace = await prepareTrialWorkspace({
      armId: 'final-candidate',
      cell,
      bindings,
    });
    onTestFinished(() => rmSync(workspace.runRoot, { force: true, recursive: true }));
    assert.deepEqual(workspace.errors, [], `${cellId}: ${workspace.errors.join('; ')}`);
    assert.equal(workspace.installedPackageSha256, bindings.candidate.sha256);
  }
});
