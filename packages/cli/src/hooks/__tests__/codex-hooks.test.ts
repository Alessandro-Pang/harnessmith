import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { createAdapter } from '../../adapters/adapters.js';
import { createProgram } from '../../app/program.js';
import { executeCommand } from '../../application/command-executor.js';
import type { CliOptions } from '../../shared/types.js';
import {
  codexHookCommand,
  codexHookPaths,
  codexPreCompactTimeoutSeconds,
  codexSessionEndTimeoutSeconds,
  installCodexHooks,
  restoreCodexHooks,
  uninstallCodexHooks,
} from '../codex-hooks.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-codex-hooks-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, HOME: root, CODEX_HOME: join(root, 'codex') };
  const scope = createAdapter('codex', { env });
  const runtimeEntry = join(root, 'package', 'bin', 'krx.mjs');
  return { root, env, scope, runtimeEntry };
}

interface HooksDocument {
  description?: string;
  hooks?: Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>>;
}

function readHooks(path: string): HooksDocument {
  return JSON.parse(readFileSync(path, 'utf8')) as HooksDocument;
}

const userHooks: HooksDocument = {
  description: 'User-owned hooks',
  hooks: {
    Stop: [{ hooks: [{ type: 'command', command: 'echo user-stop', timeout: 30 }] }],
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-policy' }] }],
  },
};

test('dry-run install previews the managed hooks with zero writes', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  const plan = installCodexHooks(scope, { dryRun: true, runtimeEntry });
  assert.equal(plan.dryRun, true);
  assert.equal(plan.action, 'install');
  assert.deepEqual(plan.managedEvents, ['PreCompact', 'SessionEnd']);
  assert.equal(plan.trust.state, 'review-required');
  assert.ok(plan.trust.nextAction.includes('/hooks'));
  assert.equal(plan.timeouts.SessionEnd, 3);
  assert.ok(plan.timeouts.SessionEnd <= 3);
  assert.equal(existsSync(scope.home), false);
  assert.equal(existsSync(paths.target), false);
  assert.equal(existsSync(paths.record), false);
});

test('install writes only managed PreCompact/SessionEnd receipt hooks and preserves user hooks', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  mkdirSync(scope.home, { recursive: true });
  writeFileSync(paths.target, `${JSON.stringify(userHooks, null, 2)}\n`);
  const before = readFileSync(paths.target, 'utf8');

  const plan = installCodexHooks(scope, { runtimeEntry });
  assert.equal(plan.action, 'install');
  assert.equal(plan.preservedHooks, 2);
  const installed = readHooks(paths.target);
  assert.equal(installed.description, 'User-owned hooks');
  assert.deepEqual(installed.hooks?.Stop, userHooks.hooks?.Stop);
  assert.deepEqual(installed.hooks?.PreToolUse, userHooks.hooks?.PreToolUse);
  const preCompact = installed.hooks?.PreCompact?.[0];
  const sessionEnd = installed.hooks?.SessionEnd?.[0];
  assert.equal(preCompact?.matcher, 'manual|auto');
  assert.equal(preCompact?.hooks[0]?.timeout, codexPreCompactTimeoutSeconds);
  assert.equal(sessionEnd?.hooks[0]?.timeout, codexSessionEndTimeoutSeconds);
  assert.equal(sessionEnd?.hooks[0]?.type, 'command');
  const command = String(sessionEnd?.hooks[0]?.command);
  assert.ok(command.includes('host signal . --stdin --json'));
  assert.ok(command.includes(runtimeEntry));
  assert.ok(
    command.startsWith(
      process.platform === 'win32' ? `"${process.execPath}"` : `'${process.execPath}'`,
    ),
  );
  assert.ok(existsSync(paths.record));
  assert.ok(existsSync(paths.backup));
  assert.equal(readFileSync(paths.backup, 'utf8'), before);

  // Re-install is idempotent: identical bytes, unchanged action.
  const installedBytes = readFileSync(paths.target, 'utf8');
  const again = installCodexHooks(scope, { runtimeEntry });
  assert.equal(again.action, 'unchanged');
  assert.equal(readFileSync(paths.target, 'utf8'), installedBytes);
});

test('restore returns the exact pre-install state and refuses silent overwrite of edits', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  mkdirSync(scope.home, { recursive: true });
  writeFileSync(paths.target, `${JSON.stringify(userHooks, null, 2)}\n`);
  const before = readFileSync(paths.target, 'utf8');
  installCodexHooks(scope, { runtimeEntry });

  // A user edit after install blocks restore without --force.
  writeFileSync(
    paths.target,
    `${JSON.stringify({ ...userHooks, description: 'edited' }, null, 2)}\n`,
  );
  assert.throws(() => restoreCodexHooks(scope, { runtimeEntry }), /changed after install/);
  const forced = restoreCodexHooks(scope, { runtimeEntry, force: true });
  assert.equal(forced.action, 'restore');
  assert.equal(readFileSync(paths.target, 'utf8'), before);
  assert.equal(existsSync(paths.record), false);
  assert.equal(existsSync(paths.backup), false);

  // A clean install with no prior file restores to absence.
  rmSync(paths.target);
  installCodexHooks(scope, { runtimeEntry });
  assert.equal(existsSync(paths.target), true);
  restoreCodexHooks(scope, { runtimeEntry });
  assert.equal(existsSync(paths.target), false);
  assert.throws(() => restoreCodexHooks(scope, { runtimeEntry }), /record exists/);
});

test('uninstall removes only managed groups and keeps unrelated user hooks', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  mkdirSync(scope.home, { recursive: true });
  writeFileSync(paths.target, `${JSON.stringify(userHooks, null, 2)}\n`);
  installCodexHooks(scope, { runtimeEntry });
  const plan = uninstallCodexHooks(scope, { runtimeEntry });
  assert.equal(plan.action, 'uninstall');
  const cleaned = readHooks(paths.target);
  assert.deepEqual(cleaned, userHooks);
  assert.equal(existsSync(paths.record), false);
  assert.equal(existsSync(paths.backup), false);

  // Uninstall again is a no-op; a file created by install is removed entirely.
  const again = uninstallCodexHooks(scope, { runtimeEntry });
  assert.equal(again.action, 'unchanged');
  rmSync(paths.target);
  installCodexHooks(scope, { runtimeEntry });
  uninstallCodexHooks(scope, { runtimeEntry });
  assert.equal(existsSync(paths.target), false);
});

test('unsafe or unreadable existing hooks fail closed without mutation', () => {
  const { scope, runtimeEntry } = fixture();
  const paths = codexHookPaths(scope.home);
  mkdirSync(scope.home, { recursive: true });

  writeFileSync(paths.target, '{ invalid json');
  assert.throws(() => installCodexHooks(scope, { runtimeEntry }), /not valid JSON/);
  assert.equal(readFileSync(paths.target, 'utf8'), '{ invalid json');

  writeFileSync(paths.target, JSON.stringify({ hooks: { Stop: 'not-an-array' } }));
  assert.throws(() => installCodexHooks(scope, { runtimeEntry }), /array of matcher groups/);

  rmSync(paths.target);
  mkdirSync(join(scope.home, 'elsewhere'), { recursive: true });
  writeFileSync(join(scope.home, 'elsewhere', 'real.json'), '{}');
  symlinkSync(join(scope.home, 'elsewhere', 'real.json'), paths.target);
  assert.throws(() => installCodexHooks(scope, { runtimeEntry }), /symbolic link/);
});

test('the hook command is a deterministic receipt invocation with official timeout limits', () => {
  const command = codexHookCommand('/usr/local/bin/node', '/pkg/bin/krx.mjs');
  assert.equal(
    command,
    process.platform === 'win32'
      ? '"/usr/local/bin/node" "/pkg/bin/krx.mjs" host signal . --stdin --json'
      : "'/usr/local/bin/node' '/pkg/bin/krx.mjs' host signal . --stdin --json",
  );
  assert.ok(codexSessionEndTimeoutSeconds <= 3);
  assert.ok(codexPreCompactTimeoutSeconds > 0);
});

test('a path containing shell substitution stays literal in the hook command', () => {
  if (process.platform === 'win32') {
    assert.throws(() => codexHookCommand('C:/$(calc)/node.exe', 'C:/pkg/krx.mjs'), /Unsafe/);
    return;
  }
  const command = codexHookCommand('/tmp/$(touch /tmp/pwned)/node', '/pkg/`id`.mjs');
  assert.equal(
    command,
    "'/tmp/$(touch /tmp/pwned)/node' '/pkg/`id`.mjs' host signal . --stdin --json",
  );
});

test('kyrbis codex-hook wiring: install/restore/uninstall and dry-run through the CLI', async () => {
  const { env, scope } = fixture();
  const paths = codexHookPaths(scope.home);
  const logs: string[] = [];
  const io = { log: (message: unknown) => logs.push(String(message)), error: () => {} };
  const execute = async (args: string[]): Promise<number> => {
    let exitCode = 0;
    const program = createProgram(async (command, options) => {
      exitCode = await executeCommand(command, options as CliOptions, {
        env,
        io,
        input: process.stdin,
        output: process.stdout,
      });
    });
    try {
      await program.parseAsync(args, { from: 'user' });
    } catch (error) {
      return (error as { exitCode?: number }).exitCode ?? 1;
    }
    return exitCode;
  };

  assert.equal(await execute(['codex-hook', 'install', '--dry-run', '--json']), 0);
  assert.equal(existsSync(paths.target), false);
  const preview = JSON.parse(logs.at(-1) ?? '');
  assert.equal(preview.command, 'codex-hook');
  assert.equal(preview.plan.dryRun, true);
  assert.equal(preview.plan.trust.state, 'review-required');

  assert.equal(await execute(['codex-hook', 'install', '--json']), 0);
  assert.equal(existsSync(paths.target), true);
  const installed = readHooks(paths.target);
  assert.ok(installed.hooks?.PreCompact);
  assert.ok(installed.hooks?.SessionEnd);

  assert.equal(await execute(['codex-hook', 'uninstall', '--json']), 0);
  assert.equal(existsSync(paths.target), false);
  assert.equal(existsSync(paths.record), false);

  assert.equal(await execute(['codex-hook', 'bogus', '--json']), 2);
});
