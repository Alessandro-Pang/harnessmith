import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { elementAt } from '../../../krx/src/__tests__/helpers/harness.js';
import { createAdapter } from '../adapters/adapters.js';

test('DeepSeek adapter installs its global rule under DSH_HOME when set', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-deepseek-config-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const configured = join(root, 'custom-dsh');
  const canonicalRoot = realpathSync.native(root);

  const adapter = createAdapter('deepseek', {
    env: {
      HOME: root,
      DSH_HOME: configured,
    },
  });

  assert.equal(adapter.label, 'DeepSeek Harness');
  assert.equal(adapter.home, join(canonicalRoot, 'custom-dsh'));
  assert.equal(adapter.instructions.length, 1);
  assert.equal(
    elementAt(adapter.instructions, 0).path,
    join(canonicalRoot, 'custom-dsh', 'AGENTS.md'),
  );
  assert.equal(typeof elementAt(adapter.instructions, 0).render, 'function');
  assert.deepEqual(
    adapter.outputs,
    adapter.instructions.map(({ path }) => ({ path })),
  );
  assert.equal(adapter.userData.home, join(canonicalRoot, '.kyrbis'));
  assert.equal(adapter.record, join(canonicalRoot, 'custom-dsh', '.kyrbis', 'install.json'));
  assert.equal(adapter.capabilities.scope, 'global');
  assert.equal(adapter.capabilities.instructionFormat, 'markdown');
  assert.equal(adapter.capabilities.nativeRuleActivation, 'host-default');
});

test('DeepSeek adapter treats empty DSH_HOME as unset', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-deepseek-empty-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const canonicalRoot = realpathSync.native(root);

  const adapter = createAdapter('deepseek', {
    env: { HOME: root, DSH_HOME: '   ' },
  });

  assert.equal(adapter.home, join(canonicalRoot, '.dsh'));
  assert.equal(elementAt(adapter.instructions, 0).path, join(canonicalRoot, '.dsh', 'AGENTS.md'));
});

test('DeepSeek adapter defaults to the documented harness home', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-deepseek-home-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const canonicalRoot = realpathSync.native(root);

  const adapter = createAdapter('deepseek', { env: { HOME: root } });

  assert.equal(adapter.home, join(canonicalRoot, '.dsh'));
});

test('DeepSeek declares the explicit skillsAgentId pi and writes only its canonical DSH target', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-deepseek-skills-id-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const canonicalRoot = realpathSync.native(root);

  const adapter = createAdapter('deepseek', {
    env: { HOME: root, DSH_AGENTS_HOME: join(root, 'custom-agents') },
  });

  // The shared ~/.agents root is a DSH read/skill target, not a second instruction write.
  assert.equal(adapter.skillsAgentId, 'pi');
  assert.deepEqual(adapter.outputs, [{ path: join(canonicalRoot, '.dsh', 'AGENTS.md') }]);
});
