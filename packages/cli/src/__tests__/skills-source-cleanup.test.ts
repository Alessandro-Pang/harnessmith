import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { beforeEach, onTestFinished, test, vi } from 'vitest';

const probe = vi.hoisted(() => ({
  stages: [] as string[],
  markers: [] as Array<{ path: string; content: string }>,
  failCp: false,
  failFdir: false,
  failRender: false,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    mkdtempSync: ((prefix: string, options?: unknown) => {
      const path = actual.mkdtempSync(prefix, options as never);
      if (String(prefix).includes('harnessmith-skill-source-')) probe.stages.push(path);
      return path;
    }) as typeof actual.mkdtempSync,
    cpSync: ((...args: Parameters<typeof actual.cpSync>) => {
      if (probe.failCp) throw new Error('injected cp failure');
      return actual.cpSync(...args);
    }) as typeof actual.cpSync,
    writeFileSync: ((
      path: Parameters<typeof actual.writeFileSync>[0],
      data: Parameters<typeof actual.writeFileSync>[1],
      options?: Parameters<typeof actual.writeFileSync>[2],
    ) => {
      const target = String(path);
      if (target.endsWith('.harnessmith-temp-resource.json')) {
        probe.markers.push({ path: target, content: String(data) });
      }
      if (probe.failRender && target.includes(`${sep}agent-harness${sep}`)) {
        throw new Error('injected render failure');
      }
      return actual.writeFileSync(path, data, options as never);
    }) as typeof actual.writeFileSync,
  };
});

vi.mock('fdir', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fdir')>();
  const RealFdir = actual.fdir;
  return {
    fdir: class extends RealFdir {
      override crawl(root?: string) {
        const builder = super.crawl(root);
        const originalSync = builder.sync.bind(builder);
        builder.sync = () => {
          if (probe.failFdir) throw new Error('injected fdir failure');
          return originalSync();
        };
        return builder;
      }
    },
  };
});

import { createAdapter } from '../adapters/adapters.js';
import { installSkills } from '../installation/skills.js';
import { HarnessmithError } from '../shared/errors.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-skills-cleanup-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: root,
    CODEX_HOME: join(root, 'codex-home'),
    HARNESS_STATE_HOME: join(root, 'state'),
    HARNESS_MEMORY_HOME: join(root, 'memory'),
    HARNESS_PERSONAL_HOME: join(root, 'rules'),
    HARNESS_REPOSITORY_ROOT: root,
    HARNESS_OWNER: 'skills-cleanup-test',
    DISABLE_TELEMETRY: '1',
  };
  delete env.HARNESS_HOME;
  return { root, env };
}

beforeEach(() => {
  probe.stages.length = 0;
  probe.markers.length = 0;
  probe.failCp = false;
  probe.failFdir = false;
  probe.failRender = false;
});

function assertCleanFailure(env: NodeJS.ProcessEnv, injected: RegExp) {
  const adapter = createAdapter('codex', { env });
  assert.throws(
    () => installSkills([adapter], env),
    (error: unknown) =>
      error instanceof HarnessmithError &&
      error.code === 'INTEGRITY_ERROR' &&
      error.exitCode === 3 &&
      /skills add failed/.test(error.message) &&
      injected.test(error.message),
  );
  assert.equal(probe.stages.length, 1);
  const stage = probe.stages[0];
  assert.ok(stage);
  assert.equal(existsSync(stage), false, `orphaned skill source stage: ${stage}`);
  // The staging directory carried a temp:scan-visible marker while it existed.
  assert.equal(probe.markers.length, 1);
  const marker = JSON.parse(probe.markers[0]?.content ?? '{}');
  assert.equal(marker.owner, 'installer');
  assert.equal(marker.purpose, 'skill-source');
  assert.equal(marker.lifecycle, 'operation');
  assert.equal(existsSync(join(env.HOME as string, '.agents', 'skills', 'agent-harness')), false);
}

test('a cp failure during skill source staging cleans the managed workspace', () => {
  const { env } = fixture();
  probe.failCp = true;
  assertCleanFailure(env, /injected cp failure/);
});

test('an fdir failure during skill source staging cleans the managed workspace', () => {
  const { env } = fixture();
  probe.failFdir = true;
  assertCleanFailure(env, /injected fdir failure/);
});

test('a render write failure during skill source staging cleans the managed workspace', () => {
  const { env } = fixture();
  probe.failRender = true;
  assertCleanFailure(env, /injected render failure/);
});

test('a successful skill install disposes the staging workspace and keeps the marker out of the skill', () => {
  const { root, env } = fixture();
  const adapter = createAdapter('codex', { env });
  installSkills([adapter], env);

  assert.equal(probe.stages.length, 1);
  const stage = probe.stages[0];
  assert.ok(stage);
  assert.equal(existsSync(stage), false);
  const skill = join(root, '.agents', 'skills', 'agent-harness');
  assert.ok(existsSync(join(skill, 'SKILL.md')));
  assert.equal(existsSync(join(skill, '.harnessmith-temp-resource.json')), false);
});
