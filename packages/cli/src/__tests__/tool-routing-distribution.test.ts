import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';

const repository = join(import.meta.dirname, '..', '..', '..', '..');
const harnessRoot = join(repository, 'template', 'skills', 'agent-harness');

test('maintainer research and repository-only rules stay outside distributed agent docs', () => {
  for (const path of [
    'docs/references/tool-inventory.md',
    'docs/references/git-project-overrides.md',
    'docs/references/tool-catalog.yaml',
  ]) {
    assert.equal(
      existsSync(join(harnessRoot, path)),
      false,
      `${path} must not be distributed as agent documentation`,
    );
  }

  const manifest = readFileSync(join(harnessRoot, 'docs', 'manifest.yaml'), 'utf8');
  assert.doesNotMatch(manifest, /tool-inventory|git-project-overrides/);
  const packageManifest = JSON.parse(readFileSync(join(repository, 'package.json'), 'utf8')) as {
    files: string[];
  };
  assert.ok(packageManifest.files.includes('template/skills/agent-harness/assets/data'));
});

test('the core tool route keeps a bounded prompt and defers detailed contracts', () => {
  const core = readFileSync(join(harnessRoot, 'docs', 'core', 'tool-routing.md'), 'utf8');
  assert.ok(
    Buffer.byteLength(core, 'utf8') <= 12_000,
    'core/tool-routing.md must stay within 12000 UTF-8 bytes',
  );
  assert.doesNotMatch(core, /LongFuncEval|RAG-MCP|StableToolBench/);
  assert.match(core, /cli-contracts\.md/);
});
