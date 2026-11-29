# Kyrbis

<p align="center">
  <img src="./apps/docs/site/public/brand/kyrbis-logo.svg" alt="Kyrbis" width="176" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/kyrbis">
    <img alt="NPM Version" src="https://img.shields.io/npm/v/kyrbis?color=orange">
  </a>
  <a href="https://www.npmjs.com/package/kyrbis">
    <img alt="NPM Downloads" src="https://img.shields.io/npm/d18m/kyrbis">
  </a>
  <a href="https://www.npmjs.com/package/kyrbis"><img alt="npm bundle size" src="https://img.shields.io/bundlephobia/minzip/kyrbis"></a>
  <a href="https://nodejs.org/"><img alt="Node.js" src="https://img.shields.io/badge/Node.js-%E2%89%A522.20-43853d.svg" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-blue.svg" /></a>
</p>

![Alt](https://repobeats.axiom.co/api/embed/4a00cfbec88908df6e48df475db48a0cf056caa1.svg "Repobeats analytics image")

**English** · [简体中文](./README.md) · [Full documentation](https://alexpang.cn/kyrbis/en/)

> Kyrbis is a cross-host Personal Harness distribution and work-state control plane: it distributes one host-neutral Personal Agent Harness to several coding-agent hosts and keeps work state available across projects and sessions.

You maintain the rules once. Adapters handle host-specific paths, previews, ownership checks, backups, upgrades, restore, and uninstall. Everything runs locally by default with no required cloud service; only an explicitly enabled project Git backup writes to your selected remote. Kyrbis does not replace your coding agent: how models reason, how tools are authorized, and how sandboxes isolate — that stays with the host.

## ✨ What Kyrbis solves

People working across several projects and coding agents see the same drift: rules copied between Codex, Cursor, Claude Code, and other hosts diverge over time. An upgrade can also overwrite files that you still maintain. When a session ends, goals, decisions, and partial results are easy to lose. Loading a growing history of documents into every prompt wastes model context that the current task needs.

Kyrbis keeps those concerns separate:

- one rule source is distributed through host-specific Adapters;
- documents are routed to a task and read when needed;
- Memory keeps sourced leads for later review instead of presenting them as project truth;
- Tasks preserve goals, checkpoints, acceptance conditions, and evidence across sessions;
- install, adopt, upgrade, restore, and uninstall preview their work, check ownership, keep backups, and retain a rollback path.

If you use one agent and your rules fit in a few lines, a hand-written `AGENTS.md` is usually simpler.

## 🚀 Start in 30 seconds

Node.js 22.20.0 or newer is required (22 or 24 LTS recommended). Install once globally; the package registers two commands: `kyrbis` for the outer install lifecycle and `krx` for all Runtime operations (bootstrap, task, memory, search, health, backup, repository-map, and more).

```bash
npm install -g kyrbis

# 1. Preview destinations, conflicts, backups, and recovery. Nothing is written.
kyrbis setup --agent codex --dry-run

# 2. Review the preview, then install and run deterministic health checks.
kyrbis setup --agent codex
```

For one-off execution, use `npx --yes kyrbis` for the outer commands and `npx --yes --package kyrbis krx ...` for Runtime commands. Another npm package, `krx-cli`, also registers `krx`; if the `krx` on PATH resolves to a different package, check it with `command -v krx` (`where.exe krx` on Windows) and use `npx --yes --package kyrbis krx ...` or the absolute path inside the package to guarantee the source.

Add `--yes` in non-interactive environments. If you already maintain host rules, run `adopt` first. It inventories existing files without writing and creates a content-bound proposal. Review the proposal, then confirm it with the same `proposalId`; existing files are not overwritten directly.

You can also ask a coding agent to follow the install protocol:

> Read [llms.txt from the npm latest release](https://unpkg.com/kyrbis@latest/llms.txt), install Kyrbis according to that protocol, run dry-run first, and ask me before writing.

## 🤖 Supported hosts

The default set contains 48 hosts: 47 whose public names equal the pinned `skills` registry IDs (Codex, OpenCode, Kimi Code CLI, Zed Agent, Pi Agent, Qwen Code, and more), plus DeepSeek Harness (its skill is explicitly installed through `pi` into the shared directory). `--agent all` expands to exactly these 48 defaults; Claude Code and Cursor are explicit special adapters outside `all`. Public names have no aliases.

| Host | Scope | Selector |
| --- | --- | --- |
| Codex | global | `codex` |
| OpenCode | global | `opencode` |
| Kimi Code CLI | global | `kimi-code-cli` |
| Zed Agent | global | `zed` |
| DeepSeek Harness | global | `deepseek` |
| Pi Agent | global | `pi` |
| Claude Code | global | `claude-code` (explicit special) |
| Cursor | project | `cursor` (explicit special) |

The remaining default hosts use the same global install pattern; `kyrbis capabilities --json` lists the full set. A global install writes to the host's personal configuration directory and applies to every project. A project install applies to one project. Cursor accepts `--project /path/to/project`; when omitted, it uses the current working directory. The [host guide](https://alexpang.cn/kyrbis/en/guide/hosts) lists actual destinations, environment variables, activation behavior, and evidence status. Hosts without a real run remain not-measured and must not be treated as host-verified.

## 🧰 Common operations

```bash
# Inspect ownership, file integrity, and safe next steps
kyrbis status --agent codex
kyrbis status --agent codex --explain

# Inventory existing rules without writing; confirm only after review
kyrbis adopt --agent codex --json
kyrbis adopt --agent codex --proposal <proposalId> --yes --json

# Restore the current record's backups, or remove the current install
kyrbis restore --agent codex
kyrbis uninstall --agent codex

# Inspect Adapter capability boundaries and a local redacted diagnostic report
kyrbis capabilities --json
kyrbis diagnostics --agent codex --json

# Export a portable personal overlay; create a proposal before importing elsewhere
kyrbis export --output ./harness-config.json --json
kyrbis import --input ./harness-config.json --json
kyrbis import --input ./harness-config.json --proposal <proposalId> --yes --json
```

`kyrbis install` (or `setup`) renders ordinary instruction files, then delegates the bundled `krx-harness` skill to the pinned `skills` package. These are separate transactions and skill failure is explicitly reported as partial. Only schema 4 single-layer records are supported; old installations, Hubs, and Runtime copies are not automatically upgraded or removed. Existing users should first read the [migration guide](https://alexpang.cn/kyrbis/en/reference/migrations). `kyrbis --version` reports the npm package version; `krx --version` reports the Runtime harnessVersion. The `krx` command executes the same-version Runtime bundle shipped in the npm package:

```bash
krx health --json
krx repository-map check --json
krx backup export /path/to/project --output ./project-backup --json
krx backup restore ./project-backup --project /path/to/target --proposal <proposalId> --yes --json
krx backup remote set /path/to/backup.git --project /path/to/project --json && krx backup enable --project /path/to/project --json && krx backup run --project /path/to/project --json
```

In a new host session, the rule entry participates in task routing automatically. For long-running work, use `task checkpoint` to save progress, pre-bind a mechanical verifier with `task accept --verifier`, then bind evidence with `task verify`; `task depend`/`task ready` manage dependencies and readiness. Only the acceptance gate allows `task close --status complete`. `search` and `memory search` default to `--mode auto`: they use full-text search when a valid index exists and fall back to a bounded scan otherwise. `--mode fulltext` fails when the index is unavailable; `--mode scan` always scans. The index is written only with explicit `--refresh-index` and remains a rebuildable cache.

See the [CLI reference](https://alexpang.cn/kyrbis/en/reference/cli) for commands, options, exit codes, and failure handling. The [lifecycle guide](https://alexpang.cn/kyrbis/en/guide/lifecycle) explains the guarantees for install, upgrade, restore, and uninstall. The [Runtime CLI reference](https://alexpang.cn/kyrbis/en/reference/runtime-cli#repository-map) covers Memory, Task, search, and Repository Map commands.

## ✅ What “installed” means

The documentation uses four states:

| State | What it proves |
| --- | --- |
| `installed` | Managed files were written and the installation record, preflight, and backup relationships are valid |
| `healthy` | Deterministic health checks of the embedded Runtime passed |
| `host-configured` | A real host loaded the rules, authentication, and permission configuration required by its own contract |
| `host-verified` | A real host completed the first controlled task and left reviewable evidence |

The installer can establish only the first two states. The last two require a real host session. Local tests, npm downloads, and GitHub traffic cannot replace host evidence. See the [First Value Loop](https://alexpang.cn/kyrbis/en/guide/first-value-loop).

## 🔒 Safety boundaries

| State | Kyrbis's contract |
| --- | --- |
| Implemented | Adapter distribution, path preflight, backups, locks, rollback, non-authoritative Memory, Task acceptance gates, privacy-safe audit records, and redacted diagnostic previews |
| Delegated to the Host | Model loops, tool/MCP scheduling, sandboxing, approvals, authentication, tokens, and cost |
| Unsupported | A universal Agent Runtime, Policy Engine, Pack/Registry, multi-agent orchestration, and automatic rule promotion |

Audit and diagnostics emit only schema-allowed metadata. A constrained `audit record` does not contain raw prompts, model output, tool arguments, file bodies, environment variables, or secrets. Whether an event actually occurred remains a host or external-attestation question. Per-capability owners, states, and evidence paths are in `apps/docs/site/capability-evidence.yaml` and its [online copy](https://github.com/Alessandro-Pang/kyrbis/blob/main/apps/docs/site/capability-evidence.yaml).

## 📚 Learn more

- [Full documentation](https://alexpang.cn/kyrbis/en/) · [Getting started](https://alexpang.cn/kyrbis/en/guide/getting-started) · [Why Kyrbis](https://alexpang.cn/kyrbis/en/guide/why-kyrbis)
- [Architecture](https://alexpang.cn/kyrbis/en/concepts/architecture) · [Boundaries](https://alexpang.cn/kyrbis/en/concepts/boundaries) · [Memory and Tasks](https://alexpang.cn/kyrbis/en/concepts/memory-and-tasks) (includes Memory Autopilot)

## 🤝 Contributing

```bash
pnpm install --frozen-lockfile
pnpm run preflight
pnpm run docs:dev
```

Contribution workflow: [CONTRIBUTING](./CONTRIBUTING.md). Vulnerability disclosure: [SECURITY](./SECURITY.md). Documentation maintenance rules: [documentation contribution guide](https://alexpang.cn/kyrbis/en/maintain/contributing-docs).

## ⭐ Star History

<a href="https://www.star-history.com/?repos=alessandro-pang%2Fkyrbis&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=alessandro-pang/kyrbis&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=alessandro-pang/kyrbis&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=alessandro-pang/kyrbis&type=date&legend=top-left" />
 </picture>
</a>

## 👥 Supporters

[![Stargazers repo roster for @Alessandro-Pang/kyrbis](https://reporoster.com/stars/Alessandro-Pang/kyrbis)](https://github.com/Alessandro-Pang/kyrbis/stargazers)

[![Forkers repo roster for @Alessandro-Pang/kyrbis](https://reporoster.com/forks/Alessandro-Pang/kyrbis)](https://github.com/Alessandro-Pang/kyrbis/network/members)

## 📄 License

[MIT](./LICENSE)

---

Questions, issue reports, and pull requests are welcome on [GitHub Issues](https://github.com/Alessandro-Pang/kyrbis/issues)!
