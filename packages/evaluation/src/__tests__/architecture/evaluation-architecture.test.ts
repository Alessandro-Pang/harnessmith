import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { openSources } from '../../../../../scripts/preflight/architecture/preflight-architecture.js';
import { moduleSpecifiers } from '../../../../../scripts/preflight/architecture/preflight-architecture-ast.js';
import { repositoryRoot } from '../../records/eval-fingerprint.js';

const sourceRoot = join(repositoryRoot, 'packages/evaluation/src');

test('the legacy Codex evaluator tree is fully decomposed', () => {
  assert.equal(
    existsSync(join(sourceRoot, 'codex')),
    false,
    'Codex execution belongs in adapters/codex; host-neutral logic belongs to its domain',
  );
});

test('shared evaluation domains never import a concrete Host adapter', () => {
  const domains = ['scenarios', 'memory', 'reasoning', 'judges', 'runner', 'scoring'];
  for (const domain of domains) {
    const { relativePaths, sources } = openSources(join(sourceRoot, domain), [
      '**/*.ts',
      '**/*.mjs',
    ]);
    assert.ok(relativePaths.length > 0, `${domain} must exist as a shared domain`);
    for (const path of relativePaths) {
      const source = sources.get(path);
      assert.ok(source, `${domain}/${path} must be parseable`);
      for (const specifier of moduleSpecifiers(source)) {
        assert.equal(
          /(?:^|\/)adapters\//u.test(specifier),
          false,
          `${domain}/${path} must not depend on a concrete adapter: ${specifier}`,
        );
      }
    }
  }
});
