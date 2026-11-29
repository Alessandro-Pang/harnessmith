/**
 * Canonical host names. The adapter registry and resolver map must cover exactly this
 * union (enforced via `satisfies`), so adding a host fails typecheck until every map is
 * exhaustive. Living in `shared` keeps the type layer free of any adapter import.
 *
 * Names are the public skills-cli Agent IDs (skills@1.7.6 registry order for the 47
 * dual-admitted defaults, then the explicit `deepseek` extension); `claude-code` and
 * `cursor` are explicit special adapters outside the default set. No aliases exist.
 */
export type AgentName =
  | 'aider-desk'
  | 'amp'
  | 'antigravity'
  | 'antigravity-cli'
  | 'autohand-code'
  | 'augment'
  | 'bob'
  | 'openclaw'
  | 'cline'
  | 'codex'
  | 'fx'
  | 'kimi-code-cli'
  | 'pi'
  | 'warp'
  | 'zed'
  | 'codearts-agent'
  | 'codebuddy'
  | 'codestudio'
  | 'command-code'
  | 'continue'
  | 'cortex'
  | 'crush'
  | 'deepagents'
  | 'devin'
  | 'droid'
  | 'forgecode'
  | 'goose'
  | 'grok'
  | 'jazz'
  | 'junie'
  | 'kilo'
  | 'kimchi'
  | 'kiro-cli'
  | 'minimax-code'
  | 'mistral-vibe'
  | 'mux'
  | 'opencode'
  | 'posit-assistant'
  | 'qoder'
  | 'qoder-cn'
  | 'qwen-code'
  | 'reasonix'
  | 'rovodev'
  | 'roo'
  | 'windsurf'
  | 'zcode'
  | 'neovate'
  | 'deepseek'
  | 'claude-code'
  | 'cursor';

/** Instruction render shapes; the adapter instruction-format extension points cover this union. */
export type InstructionFormatId = 'markdown' | 'mdc';

export interface AdapterCapabilities {
  scope: 'global' | 'project';
  instructionFormat: InstructionFormatId;
  nativeRuleActivation: 'host-default' | 'always';
  enforcement: {
    fileOwnership: 'kyrbis';
    instructions: 'advisory';
    permissions: 'host-owned';
  };
}

export interface IgnoreFile {
  path: string;
  root?: string;
  lines: string[];
  preserveEmpty?: boolean;
}

/** An always-on instruction file owned by a host, rendered from the shared entry content. */
export interface Instruction {
  path: string;
  render(content: string): string;
}

/** A regular file managed by Kyrbis inside an authorized root. */
export interface ManagedOutput {
  path: string;
  /** Authorization root when the output lives outside the adapter home. */
  root?: string;
  /**
   * Other adapters sharing this exact canonical instruction target. Shared targets are
   * written once and only removed when no remaining peer still owns them.
   */
  peers?: AgentName[];
}

/**
 * Mutable user-data paths (`~/.kyrbis` or `HARNESS_HOME`). User data is created once
 * and never rewritten or removed by installs; it is not a managed distribution scope and
 * carries no install record, entry, skill, or link.
 */
export interface UserDataPaths {
  /** Mutable user-data root: `~/.kyrbis` unless `HARNESS_HOME` overrides. */
  home: string;
  /** The user home used to derive default repository and user-data locations. */
  userHome: string;
  /** Mutable runtime state: `<home>/state` unless `HARNESS_STATE_HOME` overrides. */
  state: string;
  /** Shared personal rules overlay: `<home>/rules` unless `HARNESS_PERSONAL_HOME` overrides. */
  rules: string;
  /** Global non-authoritative memory: `<home>/memory` unless `HARNESS_MEMORY_HOME` overrides. */
  memory: string;
}

/**
 * A host Adapter owns rendered always-on instruction files, one install record chain, and
 * one operation lock. It references mutable user data but never manages it.
 */
export interface Adapter {
  scope: 'adapter';
  name: AgentName;
  label: string;
  /**
   * Explicit skills-cli install ID; defaults to `name`. Only the DeepSeek extension
   * declares a different ID (`pi`) to reach the shared `~/.agents/skills` root.
   */
  skillsAgentId?: string;
  /** Authorization root for outputs, records, backups and staging. */
  home: string;
  record: string;
  outputs: ManagedOutput[];
  localIgnoreFiles?: IgnoreFile[];
  userData: UserDataPaths;
  capabilities: AdapterCapabilities;
  project?: string;
  instructions: Instruction[];
}
