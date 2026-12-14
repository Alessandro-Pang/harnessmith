---
title: Host support
description: Install scope, path rules, and the precise meaning of support for the 48 default hosts and explicit specials
owner: maintainers
audience: users
status: active
updated: 2026-11-29
lang: en
---

# Host support

This page answers three practical questions: which coding agents Kyrbis can install into, where files
are written, and what "support" actually promises. Pick a host from the table first, then run
`setup --dry-run --json` to see the final paths on your machine; don't guess write locations from default
paths.

Kyrbis currently registers 50 Adapters: 48 default hosts plus 2 explicit specials (Claude Code and Cursor).
Think of an Adapter as a translation layer:
it handles path resolution and file-format adaptation so the same personal rules land in the location each
host's conventions expect. It doesn't replace the host's own model loop, tool scheduling, sandbox, or
permission approvals — those remain the host's territory.

Why use Adapters instead of writing files directly? Because every host has different conventions for the rule
entry point: some read a fixed file under the user's home directory, some read the project directory, and some
require a specific frontmatter format. Hardcoding these differences into the distribution template would
couple the template to hosts, and every new host would force a template change. The Adapter pattern separates
what to write (the host-neutral Harness) from where to write it and in what format (host-specific); adding a
host only requires adding an Adapter, without touching the template.

## The default set and the specials

The default set is 48 hosts: 47 whose public names equal the pinned `skills` registry IDs, plus `deepseek`
(its skill is explicitly installed through the `pi` ID into the shared root). `--agent all` expands to exactly
these 48 defaults; `claude-code` and `cursor` are explicit specials that must be named directly and are never
selected by `all`. Public names have no aliases; the frozen 79-candidate classification lives in
`packages/evaluation/catalog/hosts/host-registry-classification.v1.json`.

| Host | `--agent` | Default rule entry point | Scope and activation |
| --- | --- | --- | --- |
| Codex | `codex` | `${CODEX_HOME:-~/.codex}/AGENTS.md` | Global; host default |
| OpenCode | `opencode` | `~/.config/opencode/AGENTS.md` (fixed path) | Global; host default |
| Kimi Code CLI | `kimi-code-cli` | `${KIMI_CODE_HOME:-~/.kimi-code}/AGENTS.md` | Global; host default |
| Zed Agent | `zed` | `~/.config/zed/AGENTS.md` (Windows: `%APPDATA%\Zed\AGENTS.md`) | Global; host default |
| DeepSeek Harness | `deepseek` | `${DSH_HOME:-~/.dsh}/AGENTS.md` | Global; host default |
| Pi Agent | `pi` | `${PI_CODING_AGENT_DIR:-~/.pi/agent}/AGENTS.md` | Global; host default |
| Claude Code | `claude-code` (special) | `${CLAUDE_CONFIG_DIR:-~/.claude}/AGENTS.md` and `CLAUDE.md` | Global; host default |
| Cursor | `cursor` (special) | `<project>/.cursor/AGENTS.md` and `rules/krx-harness.mdc` | Project; MDC always |

The remaining 42 default hosts (such as `qwen-code`, `grok`, `goose`, `crush`, `cline`, `warp`, `devin`,
`windsurf`, `antigravity`) use the same global pattern; the full list and per-host paths come from
`capabilities --json` and the dry run. To see the hosts and capability scope registered by the current version, run:

```bash
npx kyrbis capabilities --json
```

This command suits scripting or confirming whether a given Adapter exists. What it outputs is the Adapters'
capability declarations; it won't resolve the current project root, environment variables, or file conflicts
for you, and it writes no files. To get the real targets for this install on this machine, run:

```bash
npx kyrbis setup --agent codex --dry-run --json
```

The dry-run output contains the resolved targets, per-file states, conflicts, backups, and recovery hints; it
is the true basis for judging, before installing, where the final changes will land.

## Global hosts and project hosts

The default hosts are all global installs: Adapters render the personal rules entry point into the user
directory the host's conventions specify and install the skill into the host's skill catalog through `skills`; one
install then applies to every project. Cursor is the only exception: it writes to the project root you explicitly
authorize, uses the current working directory when `--project` is omitted, and must be installed again for each
different project.

Why does Cursor need special handling? Because its rule-loading mechanism is project-scoped: MDC files under
`.cursor/rules/` travel with the project, not with the user. This means that if you want the same Harness in
multiple projects, you install it once in each project. The good news is that installation is repeatable and
performs a conflict check every time, so forgetting that you already installed won't cause duplicate writes.

In either scope, every path goes through containment and symlink checks before writing, preventing targets
from being redirected by symlinks to unexpected locations. In practical terms: if you or some tool once
linked `~/.codex` somewhere else (such as a sync drive), the installer detects it and stops rather than
writing files to a place you didn't expect.

The entry points in the table are plain rendered copies produced by Kyrbis, not symlinks. The skill follows the
[Agent Skills](https://agentskills.io/specification) layout — `SKILL.md` is the discovery entry point, `docs/` contains
the task-routed guidance, and `assets/` contains the templates and schemas. The skill contains no scripts and no Runtime
copy; the global `krx` command is the only public Runtime entry and executes the same-version `dist/krx.mjs`
at the npm package root. Installing and uninstalling the skill is delegated entirely to the version-pinned production
dependency `skills@1.7.6`: the installer renders the in-package template and calls `skills add`, and calls `skills remove`
on uninstall. The canonical copy and any host links are owned by `skills`: it writes the canonical copy to
`~/.agents/skills/krx-harness` and links it into each host's own global skills directory. The shared root belongs to
cline, codex, fx, kimi-code-cli, pi, warp and zed (DeepSeek reaches it through `pi`); OpenCode's skill lives at
`~/.config/opencode/skills/krx-harness`; Claude Code's skill
lives at `~/.claude/skills/krx-harness`, managed by `skills`; Cursor is project-scoped, with its skill at
`<project>/.agents/skills/krx-harness`. Cursor's `.cursor/rules/krx-harness.mdc` is still rendered by Kyrbis,
because MDC frontmatter must be generated per host. The practical consequence: every host shares one npm package version,
so upgrading once updates every installed host, and you can never end up with two hosts on different Harness versions.
Kyrbis neither creates nor depends on a `~/.agents/kyrbis` shared directory.

Your data lives in the user-data directory, `~/.kyrbis` by default (`HARNESS_HOME` overrides it), separate from
the distribution: `state/` (mutable runtime state such as Task ledgers and indexes), `rules/` (your personal overlay;
`HARNESS_PERSONAL_HOME` overrides it) and `memory/` (cross-project Memory; `HARNESS_MEMORY_HOME` overrides it). The
global CLI initializes these once on first install; upgrades never rewrite them, and `uninstall` never deletes them.

Each host keeps one small `schemaVersion: 4` install record, `.kyrbis/install.json`, next to its entry point
(Cursor's lives in `.cursor/.kyrbis/`). It stores the current version, timestamp, regular-file manifest, checksums,
and current backups. `restore` and `uninstall` handle only that layer instead of traversing old installation chains.
Hosts recover independently, user data is preserved, and `skills` exclusively owns skill removal.

Old records, Hub links, and per-Host Runtime copies are neither upgraded nor managed automatically. This version does
not delete old directories. Existing users should read the [migration guide](/en/reference/migrations) for the breaking
impact and migration steps.

Environment variable resolution and target file names belong to the outer Adapter;
the distribution template stays host-neutral. To determine the actual target paths on your machine, run
`--dry-run --json` first instead of guessing from the docs. Environment variables and platform differences can
both make the real path differ from the default. A common example: if you set `CODEX_HOME`, Codex's rule
entry point is in the location you specified rather than `~/.codex`. Note that OpenCode uses the fixed path
`~/.config/opencode/AGENTS.md`: neither `OPENCODE_CONFIG_DIR` nor `XDG_CONFIG_HOME` migrates it, and XDG
support requires frozen official source evidence first. The dry run lists the
resolved real paths; a glance before installing avoids the confusion of "installed, but can't find the
files".

## Per-host differences and caveats

- **Codex**: Besides the rule entry point, Kyrbis offers a managed PreCompact/SessionEnd receipt hook lifecycle
  (`kyrbis codex-hook install|restore|uninstall`). The hooks only deliver deterministic signals to `krx host
  signal`; they never call a model. Hook review stays with the official flow and Kyrbis never auto-trusts.
  Real Codex delivery has not been run yet, so the public status stays guided/not-measured.
- **Cursor**: Kyrbis writes only its own managed files into the repository-local Git exclude and
  `.cursor/.ignore`; it never hides or overwrites the team's existing `.cursor/` directory as a whole. When
  you share a repository with a team, it won't interfere with others' configuration. The thinking behind this
  design: the `.cursor/` directory usually already exists and may contain team-shared rules or settings, so
  Kyrbis only adds the files it manages and registers them in the Git exclude, keeping `git status` from
  being flooded with these local files.
- **Kimi Code CLI**: The Adapter targets the current TypeScript/Node.js implementation of Kimi Code CLI and
  uses `KIMI_CODE_HOME`; it does not take over the `~/.kimi/` directory used by the older Python `kimi-cli`.
  If your directory is the old one, first confirm which version you're running. This distinction is an easy
  trap: the two CLI versions can coexist with completely different rule entry points, and installing for the
  wrong version shows up as "installed, but the agent doesn't respond".
- **DeepSeek Harness**: The Adapter targets the official `dsh` / `@deepseek-ai/dsh` and manages only the
  user-global `$DSH_HOME/AGENTS.md`; project and nested candidates, permissions, and sandboxing remain
  Host-owned. Compatibility is claimed only for `@deepseek-ai/dsh@0.1.1-rc.2`,
  `@deepseek-ai/dsh-agent-instructions@0.1.1-rc.2`, and upstream tag `dsh-v0.1.1-rc.2` (commit
  `b150a551b8d465e31e418e1b2eaf5e79bbb7d28e`); other revisions require re-validation. See the
  [architecture contract](/en/concepts/architecture#deepseek-harness-contract-source-and-validation-boundary).
- **Pi Agent**: The Adapter targets the official `@earendil-works/pi-coding-agent` and manages only the
  user-global `$PI_CODING_AGENT_DIR/AGENTS.md` (default `~/.pi/agent/AGENTS.md`). That directory also holds
  Pi's sessions, settings, and authentication; the Host-file transaction writes only instructions and
  `.kyrbis/install.json`, while `skills` owns the separate skill transaction. Pi has no built-in
  permission system and runs with user-process permissions; `AGENTS.override.md` replaces `AGENTS.md` in the
  same directory. No Pi revision is pinned. See the
  [architecture contract](/en/concepts/architecture#pi-agent-contract-source-and-validation-boundary).

For exact compatibility requirements, the `llms.txt` in the corresponding npm release package is
authoritative; it is the freshest contract at each release. If you're reading an offline copy of this
document, or some time has passed since the release, `llms.txt` may contain more recent statements.

## How to interpret "support"

"Support" means the Adapter has implemented the install lifecycle, capability descriptions, and automated
regression; it does not mean every host version has completed a real runtime evaluation. These are two
different layers of commitment — don't conflate them. Distribution across the default hosts is implemented;
any host without a real run record stays not-measured (`inconclusive` in the matrix) and must never be
described as host-verified. Codex additionally has an implemented managed-hook and real-host transport
(`executable` in the matrix), but it is still not host-verified until a candidate-bound real run produces
evidence.

Why keep the two layers separate? Because "the installer can write the files in" and "the host really works
as expected" are two different things. The former is entirely under Kyrbis's control and testable:
whether paths are right, formats are right, and conflict checks take effect. The latter depends on the host's
own behavior: whether it reads the rules as agreed, loads them at the right moment, and whether its permission
system works as expected. Kyrbis can state "I wrote according to the host's public contract", but it
cannot promise on the host's behalf that "the host will definitely do so".

Per-item declarations and evidence paths are authoritative in the repository's
[capability-evidence.yaml](https://github.com/Alessandro-Pang/kyrbis/blob/main/apps/docs/site/capability-evidence.yaml).
For the limits of real host evaluation and release gates, see
[Evidence and evaluation](/en/concepts/evidence-and-evaluation).
