# Harnessmith

<p align="center">
  <img src="./apps/docs/site/public/brand/harnessmith-logo.svg" alt="Harnessmith" width="176" />
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/harnessmith">
    <img alt="NPM Version" src="https://img.shields.io/npm/v/harnessmith?color=orange">
  </a>
  <a href="https://www.npmjs.com/package/harnessmith">
    <img alt="NPM Downloads" src="https://img.shields.io/npm/d18m/harnessmith">
  </a>
  <a href="https://www.npmjs.com/package/harnessmith">
    <img alt="npm bundle size" src="https://img.shields.io/bundlephobia/minzip/harnessmith">
  </a>
  <a href="https://nodejs.org/"><img alt="Node.js" src="https://img.shields.io/badge/Node.js-%E2%89%A522.20-43853d.svg" /></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-blue.svg" /></a>
</p>

![Alt](https://repobeats.axiom.co/api/embed/4a00cfbec88908df6e48df475db48a0cf056caa1.svg "Repobeats analytics image")

**English** · [简体中文](./README.md) · [Full documentation](https://alexpang.cn/harnessmith/en/)

> Harnessmith is a cross-host Personal Harness distribution and work-state control plane: it distributes one host-neutral Personal Agent Harness to several coding-agent hosts and keeps work state available across projects and sessions.

You maintain the rules once. Adapters handle host-specific paths, previews, ownership checks, backups, upgrades, restore, and uninstall. Everything runs locally by default with no required cloud service; only an explicitly enabled project Git backup writes to your selected remote. Harnessmith does not replace your coding agent: how models reason, how tools are authorized, and how sandboxes isolate — that stays with the host.

## ✨ What Harnessmith solves

People working across several projects and coding agents see the same drift: rules copied between Codex, Cursor, Claude Code, and other hosts diverge over time. An upgrade can also overwrite files that you still maintain. When a session ends, goals, decisions, and partial results are easy to lose. Loading a growing history of documents into every prompt wastes model context that the current task needs.

Harnessmith keeps those concerns separate:

- one rule source is distributed through host-specific Adapters;
- documents are routed to a task and read when needed;
- Memory keeps sourced leads for later review instead of presenting them as project truth;
- Tasks preserve goals, checkpoints, acceptance conditions, and evidence across sessions;
- install, adopt, upgrade, restore, and uninstall preview their work, check ownership, keep backups, and retain a rollback path.

If you use one agent and your rules fit in a few lines, a hand-written `AGENTS.md` is usually simpler.

## 🚀 Start in 30 seconds

Node.js 22.20.0 or newer is required (22 or 24 LTS recommended). Install once globally; the package registers two commands: `harnessmith` for the outer install lifecycle and `harness` for all Runtime operations (bootstrap, task, memory, search, health, backup, repository-map, and more).

```bash
npm install -g harnessmith

# 1. Preview destinations, conflicts, backups, and recovery. Nothing is written.
harnessmith setup --agent codex --dry-run

# 2. Review the preview, then install and run deterministic health checks.
harnessmith setup --agent codex
```

For one-off execution, use `npx --yes harnessmith` for the outer commands and `npx --yes --package harnessmith harness ...` for Runtime commands.

Add `--yes` in non-interactive environments. If you already maintain host rules, run `adopt` first. It inventories existing files without writing and creates a content-bound proposal. Review the proposal, then confirm it with the same `proposalId`; existing files are not overwritten directly.

You can also ask a coding agent to follow the install protocol:

> Read [llms.txt from the npm latest release](https://unpkg.com/harnessmith@latest/llms.txt), install Harnessmith according to that protocol, run dry-run first, and ask me before writing.

## 🤖 Supported hosts

| Host | Scope | Selector |
| --- | --- | --- |
| Codex | global | `codex` |
| Cursor | project | `cursor` |
| Claude Code | global | `claude` (alias: `claude-code`) |
| OpenCode | global | `opencode` |
| Kimi Code CLI | global | `kimi` (alias: `kimi-code`) |
| Zed Agent | global | `zed` |
| DeepSeek Harness | global | `deepseek` (aliases: `dsh`, `deepseek-harness`) |
| Pi Agent | global | `pi` (alias: `pi-agent`) |

A global install writes to the host's personal configuration directory and applies to every project. A project install applies to one project. Cursor accepts `--project /path/to/project`; when omitted, it uses the current working directory. The [host guide](https://alexpang.cn/harnessmith/en/guide/hosts) lists actual destinations, environment variables, activation behavior, and evidence status.

## 🧰 Common operations

```bash
# Inspect ownership, file integrity, and safe next steps
harnessmith status --agent codex
harnessmith status --agent codex --explain

# Inventory existing rules without writing; confirm only after review
harnessmith adopt --agent codex --json
harnessmith adopt --agent codex --proposal <proposalId> --yes --json

# Restore the current record's backups, or remove the current install
harnessmith restore --agent codex
harnessmith uninstall --agent codex

# Inspect Adapter capability boundaries and a local redacted diagnostic report
harnessmith capabilities --json
harnessmith diagnostics --agent codex --json

# Export a portable personal overlay; create a proposal before importing elsewhere
harnessmith export --output ./harness-config.json --json
harnessmith import --input ./harness-config.json --json
harnessmith import --input ./harness-config.json --proposal <proposalId> --yes --json
```

`harnessmith install` (or `setup`) renders ordinary instruction files, then delegates the bundled `agent-harness` skill to the pinned `skills` package. These are separate transactions and skill failure is explicitly reported as partial. Only schema 3 single-layer records are supported; old installations, Hubs, and Runtime copies are not automatically upgraded or removed. Existing users should first read the [migration guide](https://alexpang.cn/harnessmith/en/reference/migrations). `harnessmith --version` reports the npm package version; `harness --version` reports the Runtime harnessVersion. The `harness` command executes the same-version Runtime bundle shipped in the npm package:

```bash
harness health --json
harness repository-map check --json
harness backup export /path/to/project --output ./project-backup --json
harness backup restore ./project-backup --project /path/to/target --proposal <proposalId> --yes --json
harness backup remote set /path/to/backup.git --project /path/to/project --json && harness backup enable --project /path/to/project --json && harness backup run --project /path/to/project --json
```

In a new host session, the rule entry participates in task routing automatically. For long-running work, use `task checkpoint` to save progress and `task verify` to bind mechanical evidence. Only the acceptance gate allows `task close --status complete`. `search` and `memory search` default to `--mode auto`: they use full-text search when a valid index exists and fall back to a bounded scan otherwise. `--mode fulltext` fails when the index is unavailable; `--mode scan` always scans. The index is written only with explicit `--refresh-index` and remains a rebuildable cache.

See the [CLI reference](https://alexpang.cn/harnessmith/en/reference/cli) for commands, options, exit codes, and failure handling. The [lifecycle guide](https://alexpang.cn/harnessmith/en/guide/lifecycle) explains the guarantees for install, upgrade, restore, and uninstall. The [Runtime CLI reference](https://alexpang.cn/harnessmith/en/reference/runtime-cli#repository-map) covers Memory, Task, search, and Repository Map commands.

## ✅ What “installed” means

The documentation uses four states:

| State | What it proves |
| --- | --- |
| `installed` | Managed files were written and the installation record, preflight, and backup relationships are valid |
| `healthy` | Deterministic health checks of the embedded Runtime passed |
| `host-configured` | A real host loaded the rules, authentication, and permission configuration required by its own contract |
| `host-verified` | A real host completed the first controlled task and left reviewable evidence |

The installer can establish only the first two states. The last two require a real host session. Local tests, npm downloads, and GitHub traffic cannot replace host evidence. See the [First Value Loop](https://alexpang.cn/harnessmith/en/guide/first-value-loop).

## 🔒 Safety boundaries

| State | Harnessmith's contract |
| --- | --- |
| Implemented | Adapter distribution, path preflight, backups, locks, rollback, non-authoritative Memory, Task acceptance gates, privacy-safe audit records, and redacted diagnostic previews |
| Delegated to the Host | Model loops, tool/MCP scheduling, sandboxing, approvals, authentication, tokens, and cost |
| Unsupported | A universal Agent Runtime, Policy Engine, Pack/Registry, multi-agent orchestration, and automatic rule promotion |

Audit and diagnostics emit only schema-allowed metadata. A constrained `audit record` does not contain raw prompts, model output, tool arguments, file bodies, environment variables, or secrets. Whether an event actually occurred remains a host or external-attestation question. Per-capability owners, states, and evidence paths are in `apps/docs/site/capability-evidence.yaml` and its [online copy](https://github.com/Alessandro-Pang/harnessmith/blob/main/apps/docs/site/capability-evidence.yaml).

## 📚 Learn more

- [Full documentation](https://alexpang.cn/harnessmith/en/) · [Getting started](https://alexpang.cn/harnessmith/en/guide/getting-started) · [Why Harnessmith](https://alexpang.cn/harnessmith/en/guide/why-harnessmith)
- [Architecture](https://alexpang.cn/harnessmith/en/concepts/architecture) · [Boundaries](https://alexpang.cn/harnessmith/en/concepts/boundaries) · [Memory and Tasks](https://alexpang.cn/harnessmith/en/concepts/memory-and-tasks) (includes Memory Autopilot)

## 🤝 Contributing

```bash
pnpm install --frozen-lockfile
pnpm run preflight
pnpm run docs:dev
```

Contribution workflow: [CONTRIBUTING](./CONTRIBUTING.md). Vulnerability disclosure: [SECURITY](./SECURITY.md). Documentation maintenance rules: [documentation contribution guide](https://alexpang.cn/harnessmith/en/maintain/contributing-docs).

## ⭐ Star History

<a href="https://www.star-history.com/?repos=alessandro-pang%2Fharnessmith&type=date&legend=top-left">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=alessandro-pang/harnessmith&type=date&theme=dark&legend=top-left" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=alessandro-pang/harnessmith&type=date&legend=top-left" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=alessandro-pang/harnessmith&type=date&legend=top-left" />
 </picture>
</a>

## 👥 Supporters

[![Stargazers repo roster for @Alessandro-Pang/harnessmith](https://reporoster.com/stars/Alessandro-Pang/harnessmith)](https://github.com/Alessandro-Pang/harnessmith/stargazers)

[![Forkers repo roster for @Alessandro-Pang/harnessmith](https://reporoster.com/forks/Alessandro-Pang/harnessmith)](https://github.com/Alessandro-Pang/harnessmith/network/members)

## 📄 License

[MIT](./LICENSE)

---

Questions, issue reports, and pull requests are welcome on [GitHub Issues](https://github.com/Alessandro-Pang/harnessmith/issues)!
