import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { repositoryRoot } from '../../../support/repository-root.js';
import { valueEvaluatorContractSha256 } from '../value-contract.js';

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-value-digest-'));
  onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  // Mirror every module the evaluator closure can reach so the copied digest matches the live one.
  cpSync(join(repositoryRoot, 'packages/evaluation/src'), join(root, 'packages/evaluation/src'), {
    recursive: true,
  });
  cpSync(join(repositoryRoot, 'scripts/release/package'), join(root, 'scripts/release/package'), {
    recursive: true,
  });
  cpSync(
    join(repositoryRoot, 'packages/evaluation/catalog/value'),
    join(root, 'packages/evaluation/catalog/value'),
    { recursive: true },
  );
  return root;
}

function appendComment(root: string, relativePath: string): void {
  const path = join(root, relativePath);
  writeFileSync(path, `${readFileSync(path, 'utf8')}\n// digest-closure mutation probe\n`);
}

test('the evaluator digest binds the transitive runner/transport/tarball closure', () => {
  const root = tempRoot();
  const baseline = valueEvaluatorContractSha256(root);
  // A faithful copy reproduces the live digest exactly.
  assert.equal(baseline, valueEvaluatorContractSha256());

  const externalDependencies = [
    'packages/evaluation/src/runner/host-process.ts',
    'packages/evaluation/src/runner/environment.ts',
    'packages/evaluation/src/adapters/codex/codex-completion.ts',
    'packages/evaluation/src/adapters/codex/transport/codex-invocation.ts',
    'packages/evaluation/src/planning/eval-runner.ts',
    'packages/evaluation/src/support/portable-path.ts',
    'scripts/release/package/npm-tarball.ts',
  ];
  for (const relativePath of externalDependencies) {
    const fresh = tempRoot();
    const before = valueEvaluatorContractSha256(fresh);
    appendComment(fresh, relativePath);
    const after = valueEvaluatorContractSha256(fresh);
    assert.notEqual(after, before, `modifying ${relativePath} must invalidate value evidence`);
  }
});

test('a value-source mutation still invalidates the digest', () => {
  const root = tempRoot();
  const before = valueEvaluatorContractSha256(root);
  appendComment(root, 'packages/evaluation/src/value/execution/value-checks.ts');
  assert.notEqual(valueEvaluatorContractSha256(root), before);
});
