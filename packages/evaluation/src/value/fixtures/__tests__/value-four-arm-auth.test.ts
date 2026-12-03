import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { readNpmPackageTarball } from '../../../../../../scripts/release/package/npm-tarball.js';
import { writeCandidateTarball } from '../../../__tests__/tarball-fixture.js';
import { repositoryRoot } from '../../../support/repository-root.js';
import { loadValueContract } from '../../contract/value-contract.js';
import { VALUE_ARM_IDS } from '../../contract/value-contract-types.js';
import { resolveValueRunBindings } from '../../execution/value-arms.js';
import { prepareTrialWorkspace } from '../value-workspace.js';

const contract = loadValueContract();

function tempDirectory(): string {
  const path = mkdtempSync(join(tmpdir(), 'kyrbis-value-auth-'));
  onTestFinished(() => rmSync(path, { force: true, recursive: true }));
  return path;
}

function bindingsFor(directory: string) {
  const candidate = join(directory, 'candidate.tgz');
  const baseline = join(directory, 'baseline.tgz');
  writeCandidateTarball(candidate, repositoryRoot);
  writeCandidateTarball(baseline, repositoryRoot, { packageVersion: '0.0.0-baseline' });
  return resolveValueRunBindings({
    baselineArtifact: baseline,
    baselineSha256: readNpmPackageTarball(baseline).sha256,
    candidateArtifact: candidate,
    candidateSha256: readNpmPackageTarball(candidate).sha256,
  });
}

function withCodexHome(directory: string, auth: string | null): () => void {
  const codexHome = join(directory, 'codex-home');
  mkdirSync(codexHome, { recursive: true });
  if (auth !== null) writeFileSync(join(codexHome, 'auth.json'), auth);
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;
  return () => {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  };
}

test('all four arms reach the host through the same isolated linked auth, never copied into evidence', {
  timeout: 240_000,
}, async () => {
  const directory = tempDirectory();
  const bindings = bindingsFor(directory);
  const sentinel = '{"token":"isolated-auth-sentinel"}\n';
  const restore = withCodexHome(directory, sentinel);
  onTestFinished(restore);
  const cell = contract.corpus.cells.find((item) => item.id === 'vc-memory-write-recall-loop');
  assert.ok(cell);

  for (const armId of VALUE_ARM_IDS) {
    const workspace = await prepareTrialWorkspace({ armId, cell, bindings });
    onTestFinished(() => rmSync(workspace.runRoot, { force: true, recursive: true }));
    assert.ok(
      !workspace.errors.some((error) => error.startsWith('host-auth-missing')),
      `${armId}: ${workspace.errors.join('; ')}`,
    );
    const authPath = join(workspace.env.CODEX_HOME as string, 'auth.json');
    assert.equal(existsSync(authPath), true, `${armId} must have isolated auth`);
    // Linked, not copied: the credential stays outside the disposable evidence roots.
    assert.equal(lstatSync(authPath).isSymbolicLink(), true, `${armId} auth must be a link`);
    assert.equal(readFileSync(authPath, 'utf8'), sentinel);
    for (const roots of Object.values(workspace.stateRoots)) {
      for (const root of roots) {
        assert.ok(
          !root.startsWith(workspace.env.CODEX_HOME as string),
          `${armId} evidence must not include CODEX_HOME`,
        );
      }
    }
  }
});

test('a missing host auth is reported honestly for every arm', { timeout: 120_000 }, async () => {
  const directory = tempDirectory();
  const bindings = bindingsFor(directory);
  const restore = withCodexHome(directory, null);
  onTestFinished(restore);
  const cell = contract.corpus.cells.find((item) => item.id === 'vc-memory-write-recall-loop');
  assert.ok(cell);
  // The two fixture-config arms do not install a package, so they isolate the auth check cheaply.
  for (const armId of ['no-memory', 'simple-fulltext'] as const) {
    const workspace = await prepareTrialWorkspace({ armId, cell, bindings });
    onTestFinished(() => rmSync(workspace.runRoot, { force: true, recursive: true }));
    assert.ok(
      workspace.errors.some((error) => error.startsWith('host-auth-missing')),
      `${armId} must report host-auth-missing`,
    );
  }
});
