import { homedir } from 'node:os';
import { join } from 'node:path';
import { canonicalPath } from '@kyrbis/shared/filesystem/path';
import { KyrbisError } from '../shared/errors.js';
import type { Adapter, AdapterCapabilities } from '../shared/types.js';
import { resolveUserData } from '../shared/user-data-paths.js';
import { type AgentName, getAdapterDefinition } from './adapter-registry.js';
import { resolveCursorAdapter } from './cursor-adapter.js';
import { type AdapterResolveContext, type AdapterResolver, hostAdapter } from './host-adapter.js';
import { normalizePiAgentDir } from './pi-paths.js';

export function adapterCapabilities(name: AgentName): AdapterCapabilities {
  return getAdapterDefinition(name).capabilities;
}

/**
 * Simple global hosts: one home directory (optionally env-overridable with `${VAR:-default}`
 * semantics) and one AGENTS.md entry at a fixed relative path. Paths follow the frozen
 * design 4.7.1 / host-registry-classification.v1.json contracts; compatibility paths that
 * hosts merely read (amp, kimi-code-cli, droid, legacy renamed-product homes) are not written.
 */
interface SimpleHostSpec {
  /** Home directory relative to the user home. */
  home: string;
  /** Environment variable overriding the home directory. */
  env?: string;
  /** Instruction file relative to the home directory. */
  file?: string;
}

/** `${VAR:-default}` home semantics: an unset, empty, or whitespace-only value falls back. */
function configuredHome(env: NodeJS.ProcessEnv, variable: string, fallback: string): string {
  const configured = env[variable];
  return canonicalPath(
    configured !== undefined && configured.trim().length > 0 ? configured : fallback,
  );
}

function simpleHostResolver(name: AgentName, spec: SimpleHostSpec): AdapterResolver {
  return ({ env, userHome, userData }) => {
    const fallback = join(userHome, spec.home);
    const agentHome = spec.env ? configuredHome(env, spec.env, fallback) : canonicalPath(fallback);
    return hostAdapter(name, agentHome, userData, {
      instructionFiles: [spec.file ?? 'AGENTS.md'],
    });
  };
}

/** Resolve Codex's always-on instruction destination; skills owns its skill catalog. */
function resolveCodexAdapter({ env, userHome, userData }: AdapterResolveContext): Adapter {
  const agentHome = configuredHome(env, 'CODEX_HOME', join(userHome, '.codex'));
  return hostAdapter('codex', agentHome, userData);
}

/** Claude Code receives both supported instruction filenames; explicit special adapter. */
function resolveClaudeCodeAdapter({ env, userHome, userData }: AdapterResolveContext): Adapter {
  const agentHome = canonicalPath(env.CLAUDE_CONFIG_DIR || join(userHome, '.claude'));
  return hostAdapter('claude-code', agentHome, userData, {
    instructionFiles: ['AGENTS.md', 'CLAUDE.md'],
  });
}

/**
 * OpenCode's always-on entry is fixed at `~/.config/opencode/AGENTS.md`. Neither
 * OPENCODE_CONFIG_DIR nor XDG_CONFIG_HOME may migrate it; XDG support requires frozen
 * official source evidence first (design 4.7.1 / T08-08).
 */
function resolveOpenCodeAdapter({ userHome, userData }: AdapterResolveContext): Adapter {
  const agentHome = canonicalPath(join(userHome, '.config', 'opencode'));
  return hostAdapter('opencode', agentHome, userData);
}

function resolveKimiCodeCliAdapter({ env, userHome, userData }: AdapterResolveContext): Adapter {
  const agentHome = configuredHome(env, 'KIMI_CODE_HOME', join(userHome, '.kimi-code'));
  return hostAdapter('kimi-code-cli', agentHome, userData);
}

export function resolveZedAgentHome(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  userHome = canonicalPath(env.HOME || homedir()),
): string {
  if (platform === 'win32')
    return canonicalPath(join(env.APPDATA || join(userHome, 'AppData', 'Roaming'), 'Zed'));
  return canonicalPath(join(userHome, '.config', 'zed'));
}

function resolveZedAdapter({ env, userHome, userData }: AdapterResolveContext): Adapter {
  return hostAdapter('zed', resolveZedAgentHome(env, process.platform, userHome), userData);
}

function resolveDeepSeekAdapter({ env, userHome, userData }: AdapterResolveContext): Adapter {
  const configured = env.DSH_HOME;
  const agentHome = canonicalPath(
    configured !== undefined && configured.trim().length > 0 ? configured : join(userHome, '.dsh'),
  );
  // DSH also reads `${DSH_AGENTS_HOME:-~/.agents}/AGENTS.md`; the canonical write target
  // stays DSH_HOME. Skills install through the explicit skillsAgentId `pi` (shared root).
  return hostAdapter('deepseek', agentHome, userData);
}

function resolvePiAdapter({ env, userHome, userData }: AdapterResolveContext): Adapter {
  const configured = env.PI_CODING_AGENT_DIR;
  const agentHome = canonicalPath(
    configured !== undefined && configured.trim().length > 0
      ? normalizePiAgentDir(configured, userHome)
      : join(userHome, '.pi', 'agent'),
  );
  return hostAdapter('pi', agentHome, userData);
}

/** Crush keeps its home under the config root but its entry sits directly in the config root. */
function resolveCrushAdapter({ env, userHome, userData }: AdapterResolveContext): Adapter {
  const configRoot = configuredHome(env, 'XDG_CONFIG_HOME', join(userHome, '.config'));
  return hostAdapter('crush', canonicalPath(join(configRoot, 'crush')), userData, {
    instructionHome: configRoot,
  });
}

/** antigravity and antigravity-cli share the canonical `~/.gemini/AGENTS.md` target. */
function resolveAntigravityAdapter({ userHome, userData }: AdapterResolveContext): Adapter {
  const geminiRoot = canonicalPath(join(userHome, '.gemini'));
  return hostAdapter('antigravity', canonicalPath(join(geminiRoot, 'antigravity')), userData, {
    instructionHome: geminiRoot,
    instructionPeers: ['antigravity-cli'],
  });
}

function resolveAntigravityCliAdapter({ userHome, userData }: AdapterResolveContext): Adapter {
  const geminiRoot = canonicalPath(join(userHome, '.gemini'));
  return hostAdapter(
    'antigravity-cli',
    canonicalPath(join(geminiRoot, 'antigravity-cli')),
    userData,
    {
      instructionHome: geminiRoot,
      instructionPeers: ['antigravity'],
    },
  );
}

/** cline, warp, and jazz share the canonical `~/.agents/AGENTS.md` target. */
function resolveSharedAgentsAdapter(
  name: 'cline' | 'warp' | 'jazz',
  peers: AgentName[],
  { userHome, userData }: AdapterResolveContext,
): Adapter {
  const agentsRoot = canonicalPath(join(userHome, '.agents'));
  return hostAdapter(name, canonicalPath(join(userHome, `.${name}`)), userData, {
    instructionHome: agentsRoot,
    instructionPeers: peers,
  });
}

/** Current Devin instruction home; Devin Desktop (formerly Windsurf) shares it. */
function resolveDevinInstructionHome(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  userHome = canonicalPath(env.HOME || homedir()),
): string {
  if (platform === 'win32')
    return canonicalPath(join(env.APPDATA || join(userHome, 'AppData', 'Roaming'), 'devin'));
  return canonicalPath(join(userHome, '.config', 'devin'));
}

function resolveDevinAdapter({ env, userHome, userData }: AdapterResolveContext): Adapter {
  const target = resolveDevinInstructionHome(env, process.platform, userHome);
  return hostAdapter('devin', target, userData, { instructionPeers: ['windsurf'] });
}

function resolveWindsurfAdapter({ env, userHome, userData }: AdapterResolveContext): Adapter {
  const target = resolveDevinInstructionHome(env, process.platform, userHome);
  return hostAdapter('windsurf', canonicalPath(join(userHome, '.codeium', 'windsurf')), userData, {
    instructionHome: target,
    instructionPeers: ['devin'],
  });
}

/**
 * Exhaustive resolver map: adding a registry entry without a path resolver fails typecheck.
 * Host-specific paths and env vars remain here; the registry stays host-identity only.
 */
const adapterResolvers = {
  'aider-desk': simpleHostResolver('aider-desk', { home: '.aider-desk', file: 'rules/AGENTS.md' }),
  amp: simpleHostResolver('amp', { home: '.config/amp' }),
  antigravity: resolveAntigravityAdapter,
  'antigravity-cli': resolveAntigravityCliAdapter,
  'autohand-code': simpleHostResolver('autohand-code', { home: '.autohand' }),
  augment: simpleHostResolver('augment', { home: '.augment', file: 'rules/AGENTS.md' }),
  bob: simpleHostResolver('bob', { home: '.bob' }),
  openclaw: simpleHostResolver('openclaw', { home: '.openclaw', file: 'workspace/AGENTS.md' }),
  cline: (context) => resolveSharedAgentsAdapter('cline', ['warp', 'jazz'], context),
  codex: resolveCodexAdapter,
  fx: simpleHostResolver('fx', { home: '.fx', env: 'FX_HOME' }),
  'kimi-code-cli': resolveKimiCodeCliAdapter,
  pi: resolvePiAdapter,
  warp: (context) => resolveSharedAgentsAdapter('warp', ['cline', 'jazz'], context),
  zed: resolveZedAdapter,
  'codearts-agent': simpleHostResolver('codearts-agent', { home: '.codeartsdoer' }),
  codebuddy: simpleHostResolver('codebuddy', { home: '.codebuddy', file: 'rules/AGENTS.md' }),
  codestudio: simpleHostResolver('codestudio', { home: '.boldcreate' }),
  'command-code': simpleHostResolver('command-code', { home: '.commandcode' }),
  continue: simpleHostResolver('continue', { home: '.continue', file: 'rules/AGENTS.md' }),
  cortex: simpleHostResolver('cortex', { home: '.snowflake/cortex' }),
  crush: resolveCrushAdapter,
  deepagents: simpleHostResolver('deepagents', { home: '.deepagents', file: 'agent/AGENTS.md' }),
  devin: resolveDevinAdapter,
  droid: simpleHostResolver('droid', { home: '.factory' }),
  forgecode: simpleHostResolver('forgecode', { home: 'forge' }),
  goose: simpleHostResolver('goose', { home: '.config/goose' }),
  grok: simpleHostResolver('grok', { home: '.grok', env: 'GROK_HOME' }),
  jazz: (context) => resolveSharedAgentsAdapter('jazz', ['cline', 'warp'], context),
  junie: simpleHostResolver('junie', { home: '.junie' }),
  kilo: simpleHostResolver('kilo', { home: '.config/kilo' }),
  kimchi: simpleHostResolver('kimchi', { home: '.config/kimchi/harness' }),
  'kiro-cli': simpleHostResolver('kiro-cli', { home: '.kiro', file: 'steering/AGENTS.md' }),
  'minimax-code': simpleHostResolver('minimax-code', { home: '.minimax', env: 'MINIMAX_DATA_DIR' }),
  'mistral-vibe': simpleHostResolver('mistral-vibe', { home: '.vibe', env: 'VIBE_HOME' }),
  mux: simpleHostResolver('mux', { home: '.xum' }),
  opencode: resolveOpenCodeAdapter,
  'posit-assistant': simpleHostResolver('posit-assistant', { home: '.posit/assistant' }),
  qoder: simpleHostResolver('qoder', { home: '.qoder' }),
  'qoder-cn': simpleHostResolver('qoder-cn', { home: '.qoder-cn' }),
  'qwen-code': simpleHostResolver('qwen-code', { home: '.qwen', env: 'QWEN_HOME' }),
  reasonix: simpleHostResolver('reasonix', { home: '.reasonix', env: 'REASONIX_HOME' }),
  rovodev: simpleHostResolver('rovodev', { home: '.rovodev' }),
  roo: simpleHostResolver('roo', { home: '.roo', file: 'rules/AGENTS.md' }),
  windsurf: resolveWindsurfAdapter,
  zcode: simpleHostResolver('zcode', { home: '.zcode' }),
  neovate: simpleHostResolver('neovate', { home: '.neovate' }),
  deepseek: resolveDeepSeekAdapter,
  'claude-code': resolveClaudeCodeAdapter,
  cursor: resolveCursorAdapter,
} as const satisfies Record<AgentName, AdapterResolver>;

export function createAdapter(
  name: AgentName,
  {
    env = process.env,
    project = process.cwd(),
  }: { env?: NodeJS.ProcessEnv; project?: string } = {},
): Adapter {
  const resolver = adapterResolvers[name];
  if (!resolver) {
    throw new KyrbisError('CLI_USAGE', `Unsupported agent: ${name}`, 2, {
      reason: 'unsupported-agent',
    });
  }
  return resolver({
    env,
    project,
    userHome: canonicalPath(env.HOME || homedir()),
    userData: resolveUserData(env),
  });
}
