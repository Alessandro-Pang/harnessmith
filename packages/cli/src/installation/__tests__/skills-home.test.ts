import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import { createAdapter } from '../../adapters/adapters.js';
import {
  assertFrozenSkillsRevision,
  assertSharedSkillTargetSupported,
  frozenSkillsRevision,
  resolvedSkillsRevision,
  resolveSkillsHome,
} from '../skills.js';

test('skills home follows USERPROFILE on Windows and HOME on POSIX', () => {
  const env = { HOME: 'C:\\custom-home', USERPROFILE: 'D:\\profile' };
  assert.equal(resolveSkillsHome(env, 'win32'), 'D:\\profile');
  assert.equal(resolveSkillsHome(env, 'linux'), 'C:\\custom-home');
});

test('the resolved skills CLI matches the frozen official revision', () => {
  assert.equal(frozenSkillsRevision, '1.7.6');
  assert.equal(resolvedSkillsRevision(), frozenSkillsRevision);
  assert.doesNotThrow(() => assertFrozenSkillsRevision());
});

test('the published manifest pins skills to the exact frozen revision (no range)', () => {
  const manifestPath = fileURLToPath(new URL('../../../../../package.json', import.meta.url));
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    dependencies?: Record<string, string>;
  };
  assert.equal(manifest.dependencies?.skills, frozenSkillsRevision);
});

test('a custom DSH_AGENTS_HOME is rejected for the DeepSeek shared skill target', () => {
  const env = { HOME: '/home/user', DSH_AGENTS_HOME: '/home/user/custom-agents' };
  const deepseek = createAdapter('deepseek', { env });
  assert.throws(
    () => assertSharedSkillTargetSupported([deepseek], env),
    /DSH_AGENTS_HOME.*default|custom agents home/i,
  );
});

test('the default DSH_AGENTS_HOME is accepted for the DeepSeek shared skill target', () => {
  const home = '/home/user';
  const env = { HOME: home, DSH_AGENTS_HOME: join(home, '.agents') };
  const deepseek = createAdapter('deepseek', { env });
  assert.doesNotThrow(() => assertSharedSkillTargetSupported([deepseek], env));
  assert.doesNotThrow(() => assertSharedSkillTargetSupported([deepseek], { HOME: home }));
});

test('a custom DSH_AGENTS_HOME does not block non-DeepSeek shared-skill adapters', () => {
  const env = { HOME: '/home/user', DSH_AGENTS_HOME: '/home/user/custom-agents' };
  const pi = createAdapter('pi', { env });
  assert.doesNotThrow(() => assertSharedSkillTargetSupported([pi], env));
});
