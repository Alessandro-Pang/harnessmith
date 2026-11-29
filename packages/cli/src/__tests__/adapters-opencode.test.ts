import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { elementAt } from '../../../krx/src/__tests__/helpers/harness.js';
import { createAdapter } from '../adapters/adapters.js';

test('OpenCode adapter installs its global rule in the fixed documented config directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-opencode-config-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const canonicalRoot = realpathSync.native(root);

  const adapter = createAdapter('opencode', { env: { HOME: root } });

  assert.equal(adapter.label, 'OpenCode');
  assert.equal(adapter.home, join(canonicalRoot, '.config', 'opencode'));
  assert.equal(adapter.instructions.length, 1);
  assert.equal(
    elementAt(adapter.instructions, 0).path,
    join(canonicalRoot, '.config', 'opencode', 'AGENTS.md'),
  );
  assert.equal(typeof elementAt(adapter.instructions, 0).render, 'function');
  assert.deepEqual(
    adapter.outputs,
    adapter.instructions.map(({ path }) => ({ path })),
  );
  assert.equal(adapter.userData.home, join(canonicalRoot, '.kyrbis'));
  assert.equal(
    adapter.record,
    join(canonicalRoot, '.config', 'opencode', '.kyrbis', 'install.json'),
  );
  assert.equal(adapter.capabilities.scope, 'global');
  assert.equal(adapter.capabilities.instructionFormat, 'markdown');
  assert.equal(adapter.capabilities.nativeRuleActivation, 'host-default');
});

test('OPENCODE_CONFIG_DIR must not migrate the always-on AGENTS.md entry', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-opencode-config-dir-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const canonicalRoot = realpathSync.native(root);

  const adapter = createAdapter('opencode', {
    env: {
      HOME: root,
      OPENCODE_CONFIG_DIR: join(root, 'custom-opencode'),
    },
  });

  assert.equal(adapter.home, join(canonicalRoot, '.config', 'opencode'));
  assert.equal(
    elementAt(adapter.instructions, 0).path,
    join(canonicalRoot, '.config', 'opencode', 'AGENTS.md'),
  );
  assert.equal(
    elementAt(adapter.outputs, 0).path,
    join(canonicalRoot, '.config', 'opencode', 'AGENTS.md'),
  );
});

test('XDG_CONFIG_HOME must not migrate the always-on AGENTS.md entry before official source is frozen', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-opencode-xdg-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const canonicalRoot = realpathSync.native(root);

  const adapter = createAdapter('opencode', {
    env: { HOME: root, XDG_CONFIG_HOME: join(root, 'xdg') },
  });

  assert.equal(adapter.home, join(canonicalRoot, '.config', 'opencode'));
  assert.equal(
    elementAt(adapter.instructions, 0).path,
    join(canonicalRoot, '.config', 'opencode', 'AGENTS.md'),
  );
});

test('OPENCODE_CONFIG_DIR and XDG_CONFIG_HOME together still leave the entry fixed', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-opencode-both-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const canonicalRoot = realpathSync.native(root);

  const adapter = createAdapter('opencode', {
    env: {
      HOME: root,
      OPENCODE_CONFIG_DIR: join(root, 'custom-opencode'),
      XDG_CONFIG_HOME: join(root, 'xdg'),
    },
  });

  assert.equal(adapter.home, join(canonicalRoot, '.config', 'opencode'));
  assert.equal(
    elementAt(adapter.instructions, 0).path,
    join(canonicalRoot, '.config', 'opencode', 'AGENTS.md'),
  );
});
