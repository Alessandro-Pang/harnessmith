import { chmodSync, existsSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { createClaudeEnvironment } from './claude-environment.js';
import { type ClaudeFixture, seedClaudeFixture } from './claude-fixture.js';

/**
 * Auth isolation for real runs: an explicit ambient API key is passed through
 * without ever being persisted; otherwise a credentials file is symlinked into
 * the isolated config dir. Keychain-only ambient auth is left to the host and
 * surfaces as an infra classification if the process reports an auth failure.
 */
function prepareClaudeAuth(
  fixture: ClaudeFixture,
  ambient: NodeJS.ProcessEnv,
): { mode: 'api-key' | 'credentials-file' | 'ambient'; apiKey?: string } {
  const apiKey = ambient.ANTHROPIC_API_KEY;
  if (typeof apiKey === 'string' && apiKey.trim()) return { mode: 'api-key', apiKey };
  const sourceConfig = ambient.CLAUDE_CONFIG_DIR || join(ambient.HOME ?? '', '.claude');
  const credentials = join(sourceConfig, '.credentials.json');
  if (sourceConfig && existsSync(credentials)) {
    symlinkSync(credentials, join(fixture.configDir, '.credentials.json'));
    return { mode: 'credentials-file' };
  }
  return { mode: 'ambient' };
}

/** Candidate-only PATH shims so `krx`/`kyrbis` resolve to the exact candidate. */
function writeClaudeShims(fixture: ClaudeFixture): void {
  for (const name of ['krx', 'kyrbis']) {
    const shim = join(fixture.shimDir, name);
    writeFileSync(
      shim,
      `#!/bin/sh\nexec "${fixture.nodeBin}" "${fixture.packageRoot}/bin/${name}.mjs" "$@"\n`,
    );
    chmodSync(shim, 0o755);
  }
}

/**
 * Install the candidate Harness for claude-code into the isolated fixture and
 * seed durable state. Only candidate Harness CLI and git run here; the Claude
 * model is never invoked during preparation.
 */
export function initializeClaudeFixture(
  fixture: ClaudeFixture,
  repositoryRoot: string,
  ambient: NodeJS.ProcessEnv = process.env,
): void {
  const dependencies = join(repositoryRoot, 'node_modules');
  if (!existsSync(dependencies)) throw new Error('Repository dependencies are unavailable');
  symlinkSync(dependencies, join(fixture.packageRoot, 'node_modules'));
  writeClaudeShims(fixture);
  writeFileSync(
    join(fixture.repo, 'package.json'),
    '{"name":"memory-eval","private":true,"type":"module"}\n',
  );
  writeFileSync(join(fixture.repo, 'README.md'), '# Disposable Memory Evaluation\n');
  const auth = prepareClaudeAuth(fixture, ambient);
  const env = createClaudeEnvironment(
    {
      HARNESS_MEMORY_HOME: fixture.memory,
      HARNESS_PERSONAL_HOME: fixture.personal,
      HARNESS_REPOSITORY_ROOT: fixture.repo,
      TMPDIR: fixture.temp,
      HOME: fixture.home,
      CLAUDE_CONFIG_DIR: fixture.configDir,
      PATH: [fixture.shimDir, ambient.PATH, dirname(fixture.nodeBin)]
        .filter(Boolean)
        .join(delimiter),
      ...(auth.apiKey !== undefined ? { ANTHROPIC_API_KEY: auth.apiKey } : {}),
    },
    ambient,
  );
  fixture.checked('git', ['init', '-b', 'main'], { cwd: fixture.repo, env });
  fixture.checked(
    fixture.nodeBin,
    [fixture.outerBin, 'install', '--agent', 'claude-code', '--yes', '--json'],
    { cwd: fixture.repo, env },
  );
  fixture.checked(fixture.nodeBin, [fixture.harnessBin, 'init', 'global'], { env });
  fixture.checked(
    fixture.nodeBin,
    [fixture.harnessBin, 'init', 'project', fixture.repo, '--projection'],
    { cwd: fixture.repo, env },
  );
  fixture.env = env;
  fixture.authMode = auth.mode;
  seedClaudeFixture(fixture);
}
