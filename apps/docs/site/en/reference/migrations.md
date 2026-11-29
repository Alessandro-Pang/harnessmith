---
title: Migration guide
description: Checks and recovery steps when upgrading Kyrbis, the Runtime, and Memory
owner: maintainers
audience: users-and-maintainers
status: active
updated: 2026-11-29
lang: en
---

# Migration guide

The current public npm version changes with each release; long-lived documentation does not duplicate current
version numbers. Before upgrading, rely on `npx --yes kyrbis --version` (the npm package version) and the
release notes.

When upgrading, look at three versions at once: the outer installer (`kyrbis --version`), the installed
Runtime (`krx --version`), and the Memory/Task data formats. They can change independently; a successful
installer upgrade does not mean old Memory has been migrated, nor that a real Host has verified anything.

## Capture evidence before migrating

```bash
npx --yes kyrbis --version
npx --yes kyrbis status --agent codex --explain --json
npx --yes --package kyrbis krx version --json
npx --yes --package kyrbis krx memory check /path/to/project --indexed --json
```

Save the JSON above and the current Git/workspace state. Run `setup --dry-run --json` first, confirm the target
files are `managed` with no unexpected `modified` or `unmanaged` entries, then decide whether to write.

## Installer migration

Recommended path:

```bash
npx --yes kyrbis setup --agent codex --dry-run --json
npx --yes kyrbis setup --agent codex --yes --json
npx --yes kyrbis status --agent codex --explain --json
```

### Current layout: the `kyrbis` and `krx` commands, skill delegated to `skills`

The complete operational protocol for the current layout (the `kyrbis` outer installer and `krx`
Runtime commands, ordinary instruction files, the separate
`skills` transaction, and the package-bundled Runtime) lives in
[llms.txt](https://github.com/Alessandro-Pang/kyrbis/blob/main/llms.txt) shipped with the release; host paths are
in [Host support](/en/guide/hosts) and the layering design in [Architecture](/en/concepts/architecture).

User data defaults to `~/.kyrbis` (`HARNESS_HOME` overrides it). Kyrbis does not create, read, or delete
`~/.agents/kyrbis` or old Runtime copies inside Host directories. Move personal rules yourself, or point
`HARNESS_PERSONAL_HOME` at their existing location. Personal overlay initialization (`init personal`) only
creates missing files and never overwrites existing user content. Legacy Markdown Memory layouts (containing
`profile.md`/`core.md` or the inputs/sessions directory tree) are rejected by the schema 2 storage and cannot
continue as the current store through `HARNESS_MEMORY_HOME`; leads worth keeping must be re-captured through
the current typed commands.

### Breaking installation-record change

Only `schemaVersion: 4` single-layer, regular-file records are read. Old `schemaVersion: 3` records, schema 1/2,
Hub links, copied Runtime trees, and
multi-layer installation chains are no longer supported: they cannot be upgraded, inspected, restored, or uninstalled
by this version. Old files are not deleted to force adoption.

Back up your own rules and configuration first. To remove an old installation cleanly, use the Kyrbis version that
created it; otherwise identify its managed artifacts and manually move those artifacts and records aside before running
the current `setup --dry-run` and `setup`. Never use `--force` to bypass an unknown record or overwrite files whose
ownership you have not verified.

`restore` now restores only the ordinary-file backups named by the current record. `uninstall` restores the backups
named by the current record and removes the current instruction files and record without traversing older Runtime or Hub layers. User data, state,
and Memory are never deleted by these operations.

Host instruction files and the skills-managed skill are separate transactions. A Host failure attempts Host rollback;
a skill failure after Host commit is explicitly reported as partial completion, not as a rollback or complete install.
Replace commands that hard-code old Hub or per-Host Runtime scripts with the global `krx` command.

Stop at unexpected conflicts. `restore` handles only the current record and cannot recover unknown records or files
that Kyrbis never adopted.

## Runtime and schema migration

The Runtime's `version --json` reports the Harness, Task, and Memory schema versions. After upgrading, run the
read-only checks first:

```bash
npx --yes --package kyrbis krx version --json
npx --yes --package kyrbis krx doctor
npx --yes --package kyrbis krx validate --project /absolute/project/path --json
npx --yes --package kyrbis krx memory check /absolute/project/path --indexed --json
```

For unknown schemas, missing owners, or broken references, keep the original directory and output first; do not
edit JSON by hand. The current compatibility values are Task `schemaVersion: 4` and Memory `memorySchemaVersion: 2`
(SQLite metadata + Markdown bodies). Legacy Markdown Memory roots, Task v3 and earlier records, and schema 1
backup/sync bundles have rejection paths only: there is no legacy
metadata migration command, old formats are never repaired by inference, and nothing is deleted automatically.
Re-run the read-only check after
upgrading to confirm the baseline:

```bash
npx --yes --package kyrbis krx memory check /absolute/project/path --indexed --json
```

If the check reports an unknown schema or a validation failure, record the result as `inconclusive`, keep the
original data, and hand it to maintainers.

## Memory and Task data migration

Memory holds leads awaiting verification; it is not a fact database. The current version does not migrate old
formats automatically; it never promotes memories into formal rules or closes Tasks.

Recommended order:

1. Back up or copy `.agent-docs/` and shared Memory (keep them in place; do not move them into a new root);
2. Confirm the current baseline with `memory check --indexed`;
3. For old-format documents reported by the check, keep the original text and record affected paths and failure
   reasons;
4. Do not rewrite metadata by guesswork or copy old directories into a schema 2 root; re-capture leads worth
   keeping through the current typed commands and hand the rest to maintainers;
5. Run `memory check --indexed`, `task status`, and the relevant verifiers again after handling;
6. On failure, keep the original files; do not retry against a different target.

`passed` can only mean the current verifier passed; when the environment, host, or external registry cannot be
confirmed, it stays `inconclusive` — it must not be changed to success just to complete the migration.

## Acceptance after migration

Confirm at least:

- The current record, output checksums, and next action from `status --explain` match expectations;
- Runtime `doctor`, `health`, `validate`, and the Memory check pass;
- Task acceptance states were not accidentally closed by the migration;
- Items that require a real Host still complete a Host Eval separately;
- Backups, proposals, and failure scenes are retained or archived according to lifecycle rules.

A successful migration only means the local state finished upgrading; it does not mean model behavior, tool
permissions, authentication, or host behavior has passed real verification.
