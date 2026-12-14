---
title: Installer CLI
description: Commands, options, and examples for the Kyrbis outer CLI
owner: maintainers
audience: users-and-maintainers
status: active
updated: 2026-11-29
lang: en
---

# Installer CLI

Kyrbis has two CLIs with different responsibilities: the outer `kyrbis` handles "installing it, and
installing it safely" — host Adapters, install transactions, backups, and restore; the routing, retrieval,
Memory, and Task commands used day to day after installation belong to the embedded Runtime and are carried by
the separate `krx` command, covered in [Runtime CLI](/en/reference/runtime-cli). This page covers only the
outer `kyrbis`.

All commands run via `npx kyrbis <command>`. `kyrbis --version` reports the npm package version; use
`krx --version` for the Runtime harnessVersion. Start with the full command table, then expand by scenario.

## Command overview

| Command | Purpose | Writes? |
| --- | --- | --- |
| `setup` | Preview, confirm, install, and verify the first Harness | No for a dry run; yes after confirmation |
| `adopt` | Inventory existing Host rules and import them safely | No by default; yes after confirming an exact proposal |
| `kyrbis` / `install` | Install or upgrade the Harness | Yes |
| `status` | Check install ownership and integrity | No |
| `restore` | Restore the file backups in the current record | Yes |
| `uninstall` | Restore the current backups and remove the current files and record | Yes |
| `capabilities` | Output Adapter scope, activation, and permission boundaries | No |
| `diagnostics` | Preview the local redacted diagnostics report | No |
| `export` | Preview or write a versioned personal overlay bundle | Yes only when `--output` is provided |
| `import` | Validate and plan, or import, a personal overlay bundle | No by default; yes after confirming an exact proposal |
| `codex-hook` | Manage the reviewed Codex PreCompact/SessionEnd receipt hooks (install/restore/uninstall) | install/restore/uninstall write; review stays with the official flow |

## Common options

| Option | Description |
| --- | --- |
| `-a, --agent <name>` | Target host; repeatable or comma-separated |
| `--project <path>` | Cursor project root; defaults to the current directory |
| `--force` | Back up and replace unmanaged or modified files |
| `--json` | Output machine-readable JSON |
| `-y, --yes` | Disable prompts; defaults to Codex when no host is specified |
| `--dry-run` | Preview targets only; performs no writes |
| `--no-init-global` | Skip shared global Memory initialization |
| `--explain` | For `status` only; explains state, evidence, risk, and a safe next step |
| `--proposal <id>` | For `adopt` and `import`; binds the exact proposal returned by a previous read-only scan |
| `--output <file>` | For `export` only; writes a new bundle file that must not already exist |
| `--input <file>` | For `import` only; reads the local bundle to validate |
| `-v, --version` | Print the version |
| `-h, --help` | Print help |

Two easily misused options deserve separate notes. `--yes` only turns off interaction and selects Codex when no
host is specified; it does not automatically accept file conflicts. `--force` takes over unmanaged or modified
files; before using it, review the dry-run/status output and the backup targets so you know exactly what will be
overwritten.

`--agent` accepts the 48 default host IDs (public names equal the pinned `skills` registry IDs, no aliases) plus
the explicit specials `claude-code` and `cursor`; `all` expands to the 48 defaults only and never includes the
specials. `capabilities --json` lists the 48 defaults (add `--agent claude-code,cursor` for the specials) and
reports capabilities only; resolved per-host paths come from `setup --dry-run --json`. See
[Host support](/en/guide/hosts).

## First-time configuration: `setup`

`setup` organizes Host selection, target roots, Adapter capability boundaries, file states, expected changes,
invariants, and recovery commands into one shared plan. `--dry-run`, interactive confirmation, and `--json` all
use exactly the same plan structure. What the preview shows is what the write does; a non-interactive real write
requires an explicit `--yes`.

```bash
npx kyrbis setup --agent codex --dry-run --json
npx kyrbis setup --agent codex
npx kyrbis setup --agent cursor --project /path/to/project --yes --json
```

The plan classifies targets as `missing`, `managed`, `unmanaged`, or `modified`, and makes `unsupported` and
`host-dependent` boundaries explicit. The confirmation step does not bypass security policy: `unmanaged` /
`modified` are denied by default, and `--force` may be used explicitly only after reviewing ownership and backup
behavior. A Host-file transaction failure attempts rollback. A skill failure after the Host commit is explicitly
partial: committed Host files are neither reported as rolled back nor presented as a complete install.

`installed-and-healthy` in the success report only means the deterministic checks for install ownership and the
embedded Runtime passed; model behavior, tool permissions, authentication, or runtime events in a real Host are
not covered. First Value states in the report use the unified vocabulary `installed`, `healthy`,
`host-configured`, `host-verified`: setup can locally prove the first two, while the last two remain
`inconclusive` without real Host evidence. Follow the machine-readable `firstValue.nextAction` in the report
(`RUN_CONTROLLED_HOST_TASK` when healthy, `INSPECT_STATUS` otherwise); `diagnostics --agent <agent> --json` is the
next step of the status projection. Then perform the first read-only controlled task from the documentation; see the
[First Value Loop](/en/guide/first-value-loop) for the complete journey.

## Safe takeover with `adopt`

`adopt` solves a common situation: you already maintain your own AGENTS.md in the host, and you don't want it
overwritten or moved by hand. By default it scans existing Host rules read-only, classifies the content item by
item as managed-compatible, user-owned overlay, conflicting rules, Host-specific configuration, or
non-importable content, and returns the import diff, backup targets, owner, rollback path, and a content-bound
`proposalId`.

```bash
# Step 1: read-only preview
npx kyrbis adopt --agent codex --json
npx kyrbis adopt --agent cursor --project /path/to/project --json

# After review, confirm explicitly with the proposalId exactly as returned
npx kyrbis adopt --agent codex --proposal <proposalId> --yes --json
```

A non-interactive write requires both `--yes` and the exact `--proposal`. If files change after the preview, the
proposal is invalidated and the command stops; secrets, symlinks, unknown formats, out-of-bounds paths, and
modified managed files all fail closed. A confirmed takeover reuses the install transaction's full preflight,
operation locks, exact backups, and rollback, and appends only portable rules to the user-owned personal
overlay; Host frontmatter, managed distribution, mutable state, and project `.agent-docs` never mix into the
overlay. Running it again after success returns only the idempotent `already-adopted`.

## Explainable status: `status --explain`

```bash
npx kyrbis status --agent codex --explain
npx kyrbis status --agent codex --explain --json
```

The explain output includes `observedState`, `reasonCode`, and action `code`, listing install records, managed
outputs, and backup evidence item by item. The explanation envelope is `version: 1` and reads `schemaVersion: 4`
install records; a breaking release can change the JSON contract, so consumers should target the documented output.

Local state can be determined as `managed`, `modified`, `unmanaged`, `partial`, or `missing`; `unsupported`
means there is no Adapter contract, and the command stops before path resolution. Each file's checksum is compared
with the current record; there is no additional whole-install content fingerprint. Checksums do not prove that the
Host has loaded the files, nor model behavior, permissions, or authentication state. Those Host-dependent
conclusions remain `inconclusive`.

The First Value projection of `status` maps only `managed` to `installed: passed`; because the command does not
run Runtime health, `healthy` remains `not-checked`. The unified next step for a managed state is
`diagnostics --agent <agent> --json`. Suggested actions are shown only as next steps, carrying
`automatic: false`, `destructive: false`, and authorization requirements; `status` never executes them
automatically.

## Redacted diagnostics: `diagnostics`

```bash
npx kyrbis diagnostics --agent codex --json
```

The report contains only allowlisted versions, Adapter capabilities, status codes, counts, SHA-256 digests,
collection budgets, failure classifications, and review commands. Raw prompts, model outputs, tool arguments,
file bodies, environment variables, secrets, user identifiers, and local paths cannot enter the report; unknown
fields are rejected by the schema. The command only previews the report to stdout — it writes no files and
uploads nothing, and you review it before sharing. By default, the decision of "can this be shown to others"
stays in your hands.

Each subcommand reads at most 256 KiB and runs for at most 10 seconds. Over-limit, timeout, no-output, and
invalid-JSON cases are all preserved as stable failure classifications; one successful collection step does not
overwrite earlier failures. Uninitialized project Memory and unperformed real Host behavior are explicitly
marked `inconclusive`.

## Managed Codex hooks: `codex-hook`

```bash
npx kyrbis codex-hook install --dry-run --json
npx kyrbis codex-hook install --json
npx kyrbis codex-hook restore --json
npx kyrbis codex-hook uninstall --json
```

Only the managed PreCompact/SessionEnd receipt hooks are installed: a hook delivers its exact JSON to
`krx host signal` for deterministic intake, never calls a model, and respects the official timeout limits.
Hook review stays with the official Codex flow; Kyrbis never auto-trusts. Real Codex delivery has not been run
yet, so the public status stays guided/not-measured and must not be described as host-verified.

## Versioned export and import

```bash
# Preview and optionally write a new file; existing output is never overwritten
npx kyrbis export --json
npx kyrbis export --output ./harness-config.json --json

# Step 1 only validates the bundle, digest, and target state, and returns a proposalId
npx kyrbis import --input ./harness-config.json --json

# After review, confirm the exact same bundle and target state
npx kyrbis import --input ./harness-config.json --proposal <proposalId> --yes --json
```

The v1 bundle allows only two representations: the personal overlay's `AGENTS.md` and the Repository Map;
managed distribution, mutable state, global/project Memory, Host credentials, caches, temporary files, and
arbitrary workspace content are always excluded. An allowlisted file containing a high-confidence secret or
exceeding 256 KiB does not enter the bundle, and the export is marked `partial`. Better to omit than to
over-include.

`import` fails closed on unknown schemas, unknown fields, digest mismatches, out-of-bounds paths, symlinks, and
invalid UTF-8. A missing target may be created; identical content is skipped idempotently; any differing content
is treated as a conflict that neither `import` nor `adopt` can merge or overwrite. Move or back up the conflict
yourself, or edit the bundle and create a new proposal. The actual write holds a personal root coordination lock and
rolls back to the snapshot on failure; changes to the bundle or targets after the proposal invalidate the `proposalId`.

## Examples

```bash
# Interactive install
npx kyrbis

# First-time configuration guidance
npx kyrbis setup --agent codex --dry-run
npx kyrbis setup --agent codex

# Preview before a multi-host install
npx kyrbis --dry-run --agent codex,opencode,kimi-code-cli

# Cursor project install
npx kyrbis install --agent cursor --project /path/to/project

# Automation checks
npx kyrbis status --agent codex --json
npx kyrbis status --agent codex --explain --json
npx kyrbis adopt --agent codex --json
npx kyrbis capabilities --json
npx kyrbis diagnostics --agent codex --json
npx kyrbis export --output ./harness-config.json --json
npx kyrbis import --input ./harness-config.json --json

# Rollback lifecycle
npx kyrbis restore --agent codex
npx kyrbis uninstall --agent codex
```

## Automation output and exit codes

Non-interactive calls should specify `--agent` explicitly and use `--json` when a stable protocol is needed.
JSON failure output is a single stderr object shaped `{version:1, ok:false, error:{code,message,exitCode}, unsupportedSchema?}`;
`message` and `exitCode` live under `error`. Scripts can parse it stably without parsing human-readable text. Note
that `status --json` can exit non-zero while printing its status document on stdout and **no** stderr error object.

| Exit code | Meaning |
| ---: | --- |
| 1 | Unclassified internal error, and also: `status` found a non-managed state, `setup` verification failed, or a skill transaction failed after the Host commit (partial completion) |
| 2 | CLI usage error |
| 3 | Security or integrity denial (including conflicts during the adopt/import phases) |
| 4 | Operation lock conflict |
| 5 | No actionable install state (e.g. restore cannot find an install record) |

Command-line arguments are the outer distributor contract. The embedded Harness CLI is carried by the separate
`krx` command, responsible for docs routing, Memory, Task, repository relationships, and audit; see
[Runtime CLI](/en/reference/runtime-cli) for the full user commands and
[Memory and tasks](/en/concepts/memory-and-tasks) for the design boundaries.
