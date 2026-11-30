import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { packageRoot } from '../../../../krx/src/__tests__/helpers/harness.js';
import { createAdapter } from '../../adapters/adapters.js';
import { codexHookPaths, installCodexHooks } from '../codex-hooks.js';

/**
 * Hook lifecycle → receipt execution. The installed command line is executed
 * exactly as Codex would run it (shell, session cwd, JSON on stdin), proving
 * the managed hook produces a fast deterministic receipt. Real Codex delivery
 * is NOT exercised here: no real host is installed, so host-side firing,
 * trust review and SessionEnd timing remain not-measured.
 */
test('the installed SessionEnd hook command persists a deterministic receipt and replays unchanged', (ctx) => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-codex-hook-receipt-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env,
    HOME: root,
    CODEX_HOME: join(root, 'codex'),
    HARNESS_HOME: join(root, 'kyrbis'),
    HARNESS_STATE_HOME: join(root, 'kyrbis', 'state'),
    HARNESS_MEMORY_HOME: join(root, 'kyrbis', 'memory'),
    HARNESS_PERSONAL_HOME: join(root, 'kyrbis', 'rules'),
  };
  const runtimeEntry = join(packageRoot, 'bin', 'krx.mjs');
  // Precondition: the bundled Runtime must load. While the unrelated Backup
  // workstream's manifest schema is mid-edit, the whole CLI fails at import
  // time; skip honestly instead of faking a receipt or touching their files.
  try {
    execSync(`"${process.execPath}" "${runtimeEntry}" version --json`, {
      env,
      encoding: 'utf8',
      timeout: 30_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    const stderr = String((error as { stderr?: string }).stderr ?? '');
    if (stderr.includes('project-backup-manifest')) {
      ctx.skip(
        'blocked: Backup workstream schema breaks Runtime import (project-backup-manifest strictRequired)',
      );
    }
    throw error;
  }
  const scope = createAdapter('codex', { env });
  installCodexHooks(scope, { runtimeEntry });
  const hooks = JSON.parse(readFileSync(codexHookPaths(scope.home).target, 'utf8')) as {
    hooks: { SessionEnd: Array<{ hooks: Array<{ command: string; timeout: number }> }> };
  };
  const group = hooks.hooks.SessionEnd[0];
  assert.ok(group);
  const handler = group.hooks[0];
  assert.ok(handler);
  assert.ok(handler.timeout <= 3);

  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  const payload = `${JSON.stringify({
    session_id: 'thr_e2e',
    transcript_path: null,
    cwd: project,
    hook_event_name: 'SessionEnd',
    reason: 'other',
  })}\n`;
  const run = (): Record<string, unknown> =>
    JSON.parse(
      execSync(handler.command, {
        input: payload,
        env,
        cwd: project,
        encoding: 'utf8',
        timeout: 30_000,
      }),
    ) as Record<string, unknown>;

  const first = run();
  assert.equal(first.status, 'persisted');
  assert.equal(first.reasonCode, 'signal-persisted');
  assert.deepEqual(first.persisted, { receipt: true, checkpoint: true, cursor: true });
  const receiptPath = String(first.receiptPath);
  assert.ok(existsSync(receiptPath));
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  assert.equal(receipt.event, 'SessionEnd');
  assert.equal(receipt.host.session, 'thr_e2e');
  assert.equal(receipt.workspace.cwd, project);
  assert.ok(String(first.signalId).startsWith('sig_'));

  // Identical delivery replays unchanged with zero mutation.
  const before = readdirSync(join(env.HARNESS_STATE_HOME, 'host-signals')).sort();
  const replay = run();
  assert.equal(replay.status, 'unchanged');
  assert.equal(replay.signalId, first.signalId);
  assert.deepEqual(readdirSync(join(env.HARNESS_STATE_HOME, 'host-signals')).sort(), before);
});
