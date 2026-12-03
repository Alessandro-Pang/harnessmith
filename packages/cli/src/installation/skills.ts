import { cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { errorMessage } from '@kyrbis/shared/errors/error-message';
import { execaSync } from 'execa';
import { fdir } from 'fdir';
import { KyrbisError } from '../shared/errors.js';
import { harnessTemplateRoot } from '../shared/package-metadata.js';
import type { Adapter } from '../shared/types.js';
import { withTemporaryWorkspace } from '../temporary-resources/temporary-resource.js';
import { installationRenderer } from './install/install-template.js';

const skillsRequire = createRequire(import.meta.url);
const skillsCli = skillsRequire.resolve('skills/bin/cli.mjs');

/**
 * The official `skills` CLI revision this installer is validated against. The shared skill target
 * layout (notably `pi` → `~/.agents/skills`) is frozen to this exact revision; a different resolved
 * version fails closed instead of silently writing to an unverified location.
 */
export const frozenSkillsRevision = '1.7.6';

export function resolvedSkillsRevision(): string {
  const manifest = skillsRequire('skills/package.json') as { version?: string };
  return typeof manifest.version === 'string' ? manifest.version : '';
}

export function assertFrozenSkillsRevision(): void {
  const actual = resolvedSkillsRevision();
  if (actual !== frozenSkillsRevision) {
    throw new KyrbisError(
      'INTEGRITY_ERROR',
      `skills CLI revision ${actual || 'unknown'} does not match the frozen official revision ${frozenSkillsRevision}`,
      3,
    );
  }
}

/**
 * DeepSeek Harness discovers the shared skill under `${DSH_AGENTS_HOME:-~/.agents}/skills`, but the
 * frozen official `skills` CLI only writes the shared `pi` target to `~/.agents/skills`. A custom
 * DSH_AGENTS_HOME would leave the installed skill invisible to the host, so the outer Adapter
 * rejects the non-default target rather than claiming a host-configured install it cannot reach.
 */
export function assertSharedSkillTargetSupported(
  adapters: Adapter[],
  env: NodeJS.ProcessEnv,
): void {
  const usesDeepSeekSharedSkill = adapters.some((adapter) => adapter.name === 'deepseek');
  if (!usesDeepSeekSharedSkill) return;
  const configured = env.DSH_AGENTS_HOME;
  if (configured === undefined || configured.trim().length === 0) return;
  const defaultRoot = join(resolveSkillsHome(env), '.agents');
  if (resolve(configured) !== resolve(defaultRoot)) {
    throw new KyrbisError(
      'SAFETY_CONFLICT',
      `DSH_AGENTS_HOME=${configured} is not the default ${defaultRoot}; the frozen skills CLI cannot install the shared DeepSeek skill into a custom agents home. Unset DSH_AGENTS_HOME or use the default ~/.agents root.`,
      3,
    );
  }
}

const agentDetectionVariables = [
  'AI_AGENT',
  'ANTIGRAVITY_AGENT',
  'AUGMENT_AGENT',
  'CLAUDECODE',
  'CLAUDE_CODE',
  'CLAUDE_CODE_IS_COWORK',
  'CODEX_CI',
  'CODEX_SANDBOX',
  'CODEX_THREAD_ID',
  'COPILOT_ALLOW_ALL',
  'COPILOT_GITHUB_TOKEN',
  'COPILOT_MODEL',
  'CURSOR_AGENT',
  'CURSOR_EXTENSION_HOST_ROLE',
  'CURSOR_TRACE_ID',
  'GEMINI_CLI',
  'OPENCODE_CLIENT',
  'REPL_ID',
] as const;

export function resolveSkillsHome(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === 'win32' ? env.USERPROFILE || homedir() : env.HOME || homedir();
}

/**
 * skills-cli install IDs are declarative: the public adapter name is used unchanged unless
 * the registry entry declares an explicit `skillsAgentId`. DeepSeek is the only exception
 * (`pi` reaches the shared `~/.agents/skills` root); there is no implicit name conversion.
 */
function skillsAgentId(adapter: Adapter): string {
  return adapter.skillsAgentId ?? adapter.name;
}

function skillScopes(adapters: Adapter[]) {
  const global = adapters.filter((adapter) => !adapter.project);
  const projects = new Map<string, Adapter[]>();
  for (const adapter of adapters.filter(({ project }) => project)) {
    const project = adapter.project as string;
    projects.set(project, [...(projects.get(project) || []), adapter]);
  }
  return [
    ...(global.length > 0 ? [{ adapters: global, global: true, cwd: process.cwd() }] : []),
    ...[...projects].map(([cwd, projectAdapters]) => ({
      adapters: projectAdapters,
      global: false,
      cwd,
    })),
  ];
}

/** Render into a managed temporary workspace so every failure path stays cleanable and scannable. */
function renderedSkillSource(
  scope: { adapters: Adapter[] },
  env: NodeJS.ProcessEnv,
  stage: string,
): string {
  const source = join(stage, 'krx-harness');
  cpSync(harnessTemplateRoot, source, { recursive: true, errorOnExist: true });
  const [adapter] = scope.adapters;
  if (!adapter) throw new Error('Cannot render a skill without an adapter');
  const render = installationRenderer(adapter.userData, env);
  const files = new fdir({ excludeSymlinks: true })
    .withFullPaths()
    .withErrors()
    .filter((path, isDirectory) => !isDirectory && /\.(?:md|json|ya?ml)$/.test(path))
    .crawl(source)
    .sync();
  for (const path of files) {
    writeFileSync(path, render(readFileSync(path, 'utf8'), path.slice(source.length + 1)));
  }
  return source;
}

function runSkills(
  action: 'add' | 'remove',
  scope: { adapters: Adapter[]; global: boolean; cwd: string },
  env: NodeJS.ProcessEnv,
): void {
  const childEnv: NodeJS.ProcessEnv = {
    ...env,
    DISABLE_TELEMETRY: '1',
    DO_NOT_TRACK: '1',
    NO_COLOR: '1',
  };
  for (const name of agentDetectionVariables) delete childEnv[name];
  const run = (source: string | null): void => {
    const args = [skillsCli, action];
    if (action === 'add') {
      if (!source) throw new Error('Cannot add a skill without a rendered source');
      args.push(source, '--skill', 'krx-harness');
    } else args.push('krx-harness');
    if (scope.global) args.push('--global');
    args.push(
      '--agent',
      ...new Set(scope.adapters.map((adapter) => skillsAgentId(adapter))),
      '--yes',
    );
    execaSync(process.execPath, args, {
      cwd: scope.cwd,
      env: childEnv,
      extendEnv: false,
      encoding: 'utf8',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 60_000,
    });
  };
  try {
    if (action === 'add') {
      // The marker keeps the staging directory visible to temp:scan while it exists, and
      // withTemporaryWorkspace disposes it after success or any cp/fdir/render/spawn failure.
      withTemporaryWorkspace(
        { owner: 'installer', purpose: 'skill-source', lifecycle: 'operation' },
        (workspace) => run(renderedSkillSource(scope, env, workspace.path)),
      );
    } else run(null);
  } catch (error) {
    throw new KyrbisError(
      'INTEGRITY_ERROR',
      `skills ${action} failed for ${scope.adapters.map(({ name }) => name).join(', ')}: ${errorMessage(error)}`,
      3,
      { cause: error instanceof Error ? error : undefined },
    );
  }
}

export function installSkills(adapters: Adapter[], env: NodeJS.ProcessEnv): void {
  assertFrozenSkillsRevision();
  assertSharedSkillTargetSupported(adapters, env);
  for (const scope of skillScopes(adapters)) runSkills('add', scope, env);
}

export function uninstallSkills(
  adapters: Adapter[],
  env: NodeJS.ProcessEnv,
  installedPeers: Adapter[] = [],
): void {
  assertFrozenSkillsRevision();
  assertSharedSkillTargetSupported([...adapters, ...installedPeers], env);
  for (const scope of skillScopes(adapters)) {
    const sharedSkill = join(resolveSkillsHome(env), '.agents', 'skills', 'krx-harness');
    const sharedSkillExisted = scope.global && existsSync(sharedSkill);
    runSkills('remove', scope, env);
    const remainingGlobalPeers = installedPeers.filter((adapter) => !adapter.project);
    if (sharedSkillExisted && !existsSync(sharedSkill) && remainingGlobalPeers.length > 0) {
      // skills cannot detect every installed Adapter or custom home. Restore the shared copy only
      // when its removal deleted a skill that a peer still owns; withScopeLocks already covers peers.
      installSkills(remainingGlobalPeers, env);
    }
  }
}
