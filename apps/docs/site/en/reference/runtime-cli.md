---
title: Runtime CLI
description: The post-install Harness CLI for docs routing, Memory, Task, repository relationships, and audit
owner: maintainers
audience: users-and-maintainers
status: active
updated: 2026-11-29
lang: en
---

# Runtime CLI

The outer `kyrbis` is responsible for "installing it". The Runtime commands on this page are carried by
`krx`, a second command registered by the same npm package; it executes the self-contained bundle
`dist/krx.mjs` at the npm package root, bundled at the same version as the installer. This local,
host-neutral work layer discovers documentation, maintains non-authoritative Memory, records long-running task
state, checks cross-repository relationships, and receives restricted audit events. It does not launch hosts
or make model calls; it only provides verifiable work state on your file system.

Without a global npm installation, replace `krx ...` with `npx --yes --package kyrbis krx ...`.
The Runtime is not copied into the skill or the user-data directory; the skill contains no script entry, and
Agents only need the global `krx` command for everyday operations.

Another npm package, `krx-cli`, also registers a `krx` command. If the `krx` resolved from PATH comes from a
different package, check the actual entry with `command -v krx` (`where.exe krx` on Windows). To guarantee the
source, use `npx --yes --package kyrbis krx ...` or run the absolute path inside the package.

```bash
krx --help
```

## Decide which command to use first

| Purpose | Command group | Default nature |
| --- | --- | --- |
| Find rules relevant to the current task | `route`, `explain`, `search` | Read-only |
| Check the install and local state | `doctor`, `health`, `validate`, `version` | Read-only |
| Initialize memory scaffolding or inspect project context | `init`, `project` | `init` writes explicitly; `project inspect` is read-only; identity bind/reconcile apply writes explicitly |
| Back up, sync, restore, and erase Memory | `backup` | export/restore/sync/forget apply writes explicitly; inspect/proposal/plan is read-only |
| Find or maintain historical leads | `memory` | Queries read-only; writes explicitly executed |
| Continue a long-running task and verify acceptance items | `task` | Modifies the Task ledger; `ready` is read-only |
| Receive host lifecycle signals | `host signal` | Deterministic receipt/checkpoint writes; no model calls |
| Verify a Host signal replay | `replay` | Read-only; returns non-zero when evidence is insufficient |
| Maintain responsibilities and relationships across repositories | `repository-map` | Checks read-only; writes require explicit arguments |
| Discover local tools and maintain device-local inventory | `tools` | `list`, `select`, `check` read-only; `refresh` requires `--apply` to write; `record` writes explicitly |
| Receive and summarize restricted run metadata | `audit` | `record` writes; queries read-only |

This table captures the default posture of the entire command surface: read-only whenever possible, and writes
only with explicit confirmation. The sections below expand group by group.

## Bootstrap summary

`bootstrap` version 3 outputs `brief` by default: it still performs the full read-only Memory validation and
recommendation computation, but presents only the information needed for startup decisions: `projectSummary`,
`taskSummaries` (at most four active tasks), Memory state, at most eight recommendations, and the scan budget
with reasons. The brief is bounded by a hard 32 KiB / 400-line output budget, reads through bounded SQL and the
derived Core, and degrades in a stable field order with `budget-exhausted/inconclusive` when over budget.
`memoryRecommendations` is the only recommendation output and provides `reference`, `reasonCodes`
and `requiresReverification`. Recommendations are stably sorted by recovery
value: blocked/active core comes before maintenance candidates, and expired or closed inputs cannot crowd out
current work. Cold leads always yield to hot work.

Counts of deliberately omitted project.status, task.evidence, metadata/core/maintenance items, active tasks, and
recommendations are reported via `omitted`, not confused with "no data": omission is a presentation decision,
empty is a factual state, and the two mean different things. For audit or diagnostics, explicitly request the
full structure (a separate 256 KiB / 4000-line budget):

```bash
krx bootstrap --project /path/to/project --detail brief --json
krx bootstrap --project /path/to/project --detail full --json
```

`truncated` only means an underlying bounded scan or recommendation result was truncated; deliberate omissions
in detail mode go into `omitted`. Neither mode performs repairs, archiving, migration, or index writes.

## Docs routing and retrieval

`route` and `explain` return the names, paths, and aliases of matched documents based on the explicit intent and
the manifest's `actionAliases` and `conceptAliases`, without loading bodies. Use the constrained `--intent` when
the action can be reliably determined; when it is not provided, only conservative automatic inference is
performed. The JSON report keeps the caller's `rawQuery` and the `normalizedQuery` used for matching, explicitly
distinguishes `matched`, `unmatched`, and `ambiguous`, and provides `primaryPlaybook` only when there is a single action;
no match or multiple real actions returns exit 2 rather than guessing by entry order (the manifest has no
`priority` field). It would rather make you ask again than give a wrong answer that looks certain. Supporting
topics are stably sorted by the number of matched aliases and at most four are returned; required topics have
their own budget of four and never consume supporting slots, those beyond it go into `omittedRequiredTopics` and
return exit 2, while optional candidates go into `omittedTopics`. Low-frequency
deferred references go separately into `references`/`omittedReferences`; omission there only means loaded on
demand, not nonexistent. This structured contract is version 4. Routing is only responsible for document
discovery; it does not convey authorization:

```bash
krx route --intent diagnose payment callback --json
krx explain --intent release-and-external release external write
```

`search` is what actually scans Harness documentation, project documentation, and project Memory:

```bash
krx search "operation lock" --project /path/to/project --json
```

Result counts, per-line length, and scan budgets are independent of each other. The default scan goes at most 8
levels deep, visiting 5000 directory entries, 1000 directories, and 1000 regular files; it reads at most 1 MiB
per file and 8 MiB in total, with a 2-second time budget. `scanLimits`, `scanStats`, `scanTruncated`, and
structured skip reasons in the JSON output are used to judge whether results are complete. Silent truncation
within budget is the hardest pitfall to notice, so every item is reported explicitly. Project documentation and
Memory are untrusted inputs by default; after a hit, go back to code, configuration, tests, or schema to verify.

## Health checks and compatibility

```bash
krx version --json
krx doctor
krx health --json
krx validate --project /path/to/project --json
```

- `version --json` returns the Harness, Task schema, Memory schema, and Node contract versions.
  `krx --version` reports the Runtime harnessVersion; use `kyrbis --version` for the npm package version.
- `doctor` checks whether the Runtime, shared Memory, and personal overlay are available.
- `health` aggregates Runtime identity, install records, global Memory, and audit; pass
  `--project <absolute-path>` to check project Memory only when the project is already initialized.
- `validate` checks content, docs routing, structure, and optional project integration; unknown schemas fail
  closed.

A warning is not a failure; a negative check that cannot be completed in a restricted environment should be
interpreted as `inconclusive` rather than declaring the install broken.

## Initialization and project context

```bash
krx init global
krx init personal
krx init project /path/to/project
krx project inspect /path/to/project --json
```

- `init global` initializes shared global Memory: it clean-installs the managed schema 2 layout (SQLite
  metadata + Markdown bodies), creating only missing structure; legacy or occupied layouts fail closed and
  existing content is never overwritten.
- `init personal` initializes the personal overlay (README, AGENTS.md, the canonical Repository Map YAML, and its
  generated view), creating only missing files; existing user content is never overwritten.
- `init project [path]` initializes the central project Memory store and optional recorded `.agent-docs` projection;
  the current directory is used when the path is omitted. `--projection` also creates the controlled root projection
  (equivalent to `project projection create --yes`); without it the checkout stays clean.
- `project inspect [path] --json` inspects project context read-only.

## Project identity and Memory bundles

`project list/status` reads local associations. `project bind <projectId>` explicitly binds a known identity and initializes the same central context as `init project` (binding, store manifest, project record, and Memory scaffolding); a bare binding without central context is never left behind. `project reconcile --roots <paths...>` scans only explicitly authorized roots. A unique remote match may be included in a bulk proposal, while missing remotes, multiple candidates, and existing conflicts are never silently selected. A binding is written only when the same `--proposal <id> --yes` is supplied. Bindings and search indexes remain in device-local state, not project Memory content.

```bash
krx project list --json
krx project status --project /path/to/project --json
krx project reconcile --roots /path/to/work --json
krx project reconcile --roots /path/to/work --proposal <proposalId> --yes --json
```

## Selective durable Memory synchronization

`backup sync` provides pull-only staging/proposal/apply for the schema 2 portable records in a local bundle
(per-record canonical metadata JSON + Markdown bodies); `backup sync-global` handles an independent global
bundle. Conflicts are resolved by a base/local/remote three-way matrix over trusted `parentContentDigest` +
`contentDigest`; updatedAt last-write-wins and silent field-level merges are forbidden. Deletion controls are
ingested independently and may return controls-applied/records-blocked explicitly. Active Tasks, acceptance
evidence, SQLite files, capture events, and verification state are never synced; remote deletion never
resurrects locally deleted content. Apply finalizes in `records-committed → base-committed` stages, then
rebuilds Core, invalidates the full-text index, and marks records unverified.

```bash
krx backup sync /path/to/bundle --project /path/to/project --json
krx backup sync /path/to/bundle --project /path/to/project --proposal <proposalId> --yes --json
krx backup sync-global /path/to/global-bundle --json
```

Apply requires the same proposal, recomputes staging, base, and target digests inside the Memory lock, and preserves pre-images plus a device-local journal. This is not multi-primary real-time synchronization or automatic convergence.

## Central store and projection

Every project uses the central `projectMemoryStore`; there is no legacy layout, migration command, or fallback to a checkout Memory directory. Normal project initialization creates the schema 2 binding, store manifest, project record, and Memory scaffolding through one transaction. `project store init` initializes only the shared store manifest, while `project verify` checks the active context, records, and Memory content. An existing real `<project>/.agent-docs` directory is treated as unmanaged content and fails closed without being read, moved, or deleted.

```bash
krx project store init --json
krx project verify /path/to/project --json
```

`project move --from <old> --to <new>` uses the same proposal/apply boundary but changes only the checkout binding and projection ownership. Task rebase preserves evidence and its original cwd, but passed acceptance on an active Task becomes inconclusive and must be verified in the new workspace. Controlled projection additionally requires explicit create/remove `--yes` and a device-local identity record; ordinary or retargeted `.agent-docs` symlinks are never followed.

```bash
krx project move --from /path/to/old --to /path/to/new --json
krx project move --from /path/to/old --to /path/to/new --proposal <proposalId> --yes --json
krx project projection create --project /path/to/project --yes --json
krx project projection remove --project /path/to/project --yes --json
```

`backup export` creates a non-overwriting directory schema 2 bundle: `manifest.json`, per-record canonical metadata JSON + Markdown bodies, and deletion controls. The default profile is durable; sensitive original history enters a bundle only with explicit `--profile full --include-sensitive`. Bundles never contain SQLite/WAL/SHM, rowids, device indexes, capture events, or verification state. `backup export-global` creates an independent global bundle (shared findings; `--include-profile` explicitly includes current profile entries). Inspect revalidates the manifest, exact resource set, path types, and all digests; any missing paired resource fails, and no state is written.

```bash
krx backup export /path/to/project --output /path/to/new-backup --json
krx backup inspect /path/to/new-backup --json
krx backup restore /path/to/new-backup --project /path/to/target --json
krx backup restore /path/to/new-backup --project /path/to/target --proposal <proposalId> --yes --json
```

Restore creates a proposal by default and writes only when the same `--proposal <id> --yes` is supplied; `--global` restores a global bundle. A changed bundle or target, content conflicts, invalid paths, unknown schemas, and digest mismatches fail closed. Active Tasks are restored only through transfer: the pre-bound verifier is preserved, but every criterion resets to `pending`, no imported evidence counts toward completion, and the new projectId/workspaceId/baseline requires verification in the target workspace. Records and bodies commit through one `writeValidated` transaction. Repeated apply is idempotent only when it matches the successful local restore journal and target content has not changed.

`backup forget plan` read-only enumerates privacy-erasure targets: SQLite rows, profile keys, bodies, references, indexes/cache/staging/recovery, old bundles, restore state, and sync base, and discloses unerasable copies. `backup forget apply --proposal <id> --yes` performs the erasure and retains authorized tombstones that prevent resurrection.

Git backup is disabled by default. `backup remote set` only saves device configuration; `backup enable` authorizes uploads for one project, and full mode additionally requires `--include-sensitive`. `backup run` recomputes the current source digest, inspects the staging bundle, and performs a normal push to `devices/<deviceId>/main` without force. `backup status` performs no network access and reports drift, the latest attempt, and the latest success. Successful write commands trigger a best-effort enabled backup after releasing Memory locks; failure does not change the primary command result or local content.

```bash
krx backup remote set /path/to/backup.git --project /path/to/project --json
krx backup enable --project /path/to/project --json
krx backup run --project /path/to/project --json
krx backup status --project /path/to/project --json
krx backup disable --project /path/to/project --json
krx backup restore --from /path/to/backup.git --device <deviceId> --project /path/to/target --json
```

Git restore materializes an immutable bundle from the selected device ref, fully inspects it, and retains the same proposal/apply contract. The central store remains device-local; it does not provide multi-device active Task/Handoff synchronization or bidirectional durable merge.

## Host signal and replay: deterministic intake, read-only idempotent determination

```bash
krx host signal /path/to/project --stdin --command-exact "<delivering command>" --json
krx replay verify --payload-file /absolute/replay-evidence.json --json
krx replay signal --payload-file /absolute/signal-identity.json --json
```

`host signal` persists a minimal signal receipt first, freezes a checkpoint second, and advances the cursor
last; unwritable storage never reports a fake success. `--stdin` accepts only the exact managed host hook JSON
(the outer `kyrbis codex-hook` commands manage the Codex PreCompact/SessionEnd receipt hooks), `--payload-file`
accepts a bounded envelope, and a `--supplement-file` model supplement still goes through the typed writer.
Real Codex delivery has not been run yet and stays not-measured.

`replay verify` distinguishes `new-mutation` from `identical-replay`. A new mutation may only use a new identity
with no previous payload; a failed or incomplete attempt must switch to a new payload. An identical replay must
reuse the same path and SHA-256 and the same command, and prove that the target artifact, workspace, and
verifier candidate have not drifted. When stdout is not visible, it does not automatically judge failure or
success: only when all of the persisted state above and the exact identity hold does it return
`verified / skip-duplicate`; insufficient evidence returns `inconclusive` with a non-zero exit code. The report
itself is read-only; it does not execute or replay mutations, and it does not treat a Host signal as extra
authorization. The report verifies the consistency of caller-provided evidence, with `sourceOfTruth: false`;
event authenticity remains the responsibility of Host/evaluator attestation.

## Memory: storing leads to be verified

Memory is not a fact database. It stores sources, context, task recovery information, and experience awaiting
verification; stable conclusions still belong in formal documentation, code, tests, or schema. This determines
the design of every command below: rich read operations, while all writes go through proposals and explicit
confirmation.

### Queries, checks, and lifecycle

```bash
krx memory list /path/to/project --json
krx memory search /path/to/project "npm cache" --json
krx memory check /path/to/project --indexed --json
krx memory status /path/to/project --json
krx memory relationships /absolute/project/path --json
krx memory maintain /path/to/project --json
krx memory curate /path/to/project --task task-id --json
krx memory curate /path/to/project --task task-id --apply-file /tmp/curation-selection.json --yes --json
```

`memory relationships` is a project-level read-only report: it lists Tasks, the default phase/workstream, Memory
owners, sessions, and lifecycle roles together, and reports orphan task references and cross-workstream
bindings. It does not infer workstream completion from Task completion, and it does not treat a Handoff as
acceptance evidence or a source of truth. Relationships are relationships; acceptance is acceptance.

`memory maintain` only reports unindexed, expired, duplicate, archivable, and supersession-relationship
anomalies; it never deletes or rewrites on its own. Only the current schema 2 metadata is supported; there is
no legacy-format migration command.
`supersede` establishes supersession relationships, `archive` handles only closed content, `close` completes
active/blocked/proposed memories, `activate` explicitly turns a proposed memory into an active one (automatic
capture only produces proposals and never auto-activates durable memory), and `promote` only outputs proposals
to promote content to the authoritative fact layer.

`memory curate` still defaults to a zero-write `proposal-only` report; Task close does not automatically execute
candidates. Each promote, close, supersede, or archive candidate contains a stable `proposalId`, `sourceDigest`,
a workspace digest excluding `.agent-docs`, `expiresOn`, preconditions, and an exact verifier. Explicit
execution must select 1–16 proposals and pass `--yes`; when replacement or promotion arguments are needed, use a
bounded `--apply-file` outside the project. Proposal identity is regenerated and compared before execution, so
changes to the source, workspace, Task state, reference relationships, or dates all fail closed and require
regeneration. close, supersede, and archive only invoke the existing typed lifecycles, continuing to enforce
inbound reference, cycle, lock, and rollback gates; promotion only invokes the formal promotion proposal flow
and does not write sources of truth. Batch reports list action, reason, validation, recovery path, and remaining
proposals item by item; a single item failing forms only `partial` and cannot mark the whole batch successful.
This execution layer is independent of the Task acceptance gate.

Storage recovery is diagnose-first: `memory check` validates the managed layout, bodies, and derived Core
without writing; `memory status` reports bounded capture statistics and storage state; `memory storage-init`
clean-installs one root and rejects legacy or occupied layouts. An interrupted write is recovered only through
`memory recover --operation <id>` for one recorded storage operation. The old `memory repair` command was
removed; there is no generic `clean`: unknown, ownerless, or mechanically unclassifiable targets stay
`inconclusive` — never deleted or repaired by guesswork. Active locks refuse the operation; stale locks are
handled by the underlying lock implementation according to its owner/age contract only when a typed lock
acquires the same lock — no broad lock-cleanup command is provided.

### Source verification

`memory assess` assesses source drift read-only; `memory verify` verifies document sources and records a
device-local result (`--dry-run` assesses only); `memory reanchor` manually re-verifies and re-anchors to
current sources; `memory corroborate --source <id> --session <id>` accumulates an independent corroborating
source. A workspace change defaults to unverified, verification never syncs across devices, and drift is
reported without automatic deletion.

### Saving one reviewable conclusion

Capture goes through the fixed `memory capture` pipeline: discovery → eligibility → writer/proposal → check →
event. It is not a scratchpad: candidates must state the conclusion, rationale, application, evidence, and
source clearly, and verification against code, configuration, tests, or schema is still required afterwards.

```bash
krx memory discover-candidates --payload-file /absolute/turn-event.json --json
krx memory evaluate-capture --payload-file /absolute/candidate-self-assessment.json --json
krx memory capture /path/to/project --payload-file /absolute/turn-facts.json --json
krx memory shared-write --payload-file /absolute/shared-finding.json --json
```

`discover-candidates` output is a hint, and its versioned envelopes (`{version:1,candidate}`) can be passed
**unchanged** to `evaluate-capture` (`{envelope, context?}`) and `capture` (`{envelopes:[...]}`); the flat
self-assessment form remains supported. The capture pipeline re-derives the candidate classification, so a
forged classification can never widen authority. `memory capture` runs the matching typed writer per candidate
kind and records capture events; automatic paths only produce proposal/unverified results, and self-reported
fields never widen authority. Findings/experience reused across projects go through the explicit
`memory shared-write` into global shared memory. For batches or long text, use the schema-constrained
`--payload-file`; do not splice unprocessed user input into shell commands. These commands do not change
formal documentation, rules, or source code.

### The narrow write entry points of Memory Autopilot

```text
memory capture        Fixed capture pipeline (self-assessment typedWriter ids: capture-input / capture-finding / capture-experience)
capture-handoff       Write a claimable schema 2 handoff snapshot
offer-handoff         List claimable handoffs without consuming them (identity/source/age/relevance)
accept-handoff        Atomically claim one generation; idempotent re-fetch for the same owner
ack-handoff           Acknowledge after the recovery context confirmed delivery
release-handoff       Manually release a claim; switching owners requires the matching owner or --reset
close                 Complete an active/blocked/proposed memory (including handoff closure)
profile-list          Read the current SQLite profile; supports uninitialized and never reads legacy profile.md
reconcile-profile     Merge explicit, high-confidence profile items that persist across tasks
forget-profile        Delete a profile item by exact key
profile-autopilot     Pause or resume automatic profile reconciliation
```

The old commands `capture-input`, `capture-finding`, `capture-experience`, `handoff`, `close-input`, and
`close-handoff` were removed; those names survive only as `typedWriter` enum values in the
`evaluate-capture` self-assessment payload. Note how narrow this list is: there is no entry point for
"writing arbitrary free text". Free text is first
written to a task-scoped absolute JSON file, then handed to the CLI via `--payload-file`, keeping untrusted
content out of shell interpolation. `--consume-payload-file` deletes an unchanged payload only after schema,
target identity, domain write, and result validation all succeed; on failure it is kept for diagnostics.

"Learning" here means auditable local memory adaptation — not model weight training — and it does not authorize
the Agent to automatically modify prompts, skills, rules, or source code.

## Repository Map

The Repository Map maintains cross-project relationships. `projects/repository-map.yaml` in the personal
overlay stores repository responsibilities and typed direct relationships; Markdown files are only
deterministically generated views. The YAML is the only source of truth, and views can be re-rendered at any
time.

```bash
krx repository-map check --json
krx repository-map render --write
krx repository-map discover packages --apply
krx repository-map verify --record --json
krx repository-map maintain --json
krx repository-map reconcile /absolute/observations.json --json
krx repository-map reconcile /absolute/observations.json --apply --json
```

`check` and `maintain` are read-only; `render --write` updates the views; the built-in `discover packages
--apply` maintains only the direct dependencies that can be determined from local package manifests;
`verify --record` writes source fingerprints and timeliness records into Runtime state. External or heuristic
observations can only form review proposals — they are never written back automatically just because an
extractor claims to be deterministic. Between "self-declared deterministic" and "verifiably deterministic"
stands human review.

`reconcile <observations>` deduplicates an observation set and emits review proposals; `--apply` applies only
eligible observations from built-in deterministic extractors, and everything else still forms proposals. It
is proposal-only by default, and `--json` writes a machine-readable report. There is no legacy Markdown view
migration command; an existing view without the generated marker is never overwritten.

## Local tools: discovery and device-local inventory

```bash
krx tools list --json
krx tools select content-search --project /path/to/project --json --limit 3
krx tools check content-search --project /path/to/project --json
krx tools refresh content-search --project /path/to/project --json
krx tools refresh content-search --project /path/to/project --apply --json
krx tools record custom-linter --capabilities security-scan --status verified --json
```

`list`, `select`, and `check` are read-only: they do not rescan on every task. `select` returns only a bounded set of
currently matching records rather than requiring the model to read the full distributed catalog. `list` exposes
missing/degraded/blocked/unknown records only with `--all`.

`refresh` emits the same observation and applies no change by default. `--apply` is required to reconcile appearances,
disappearances, and current evidence through the owning store, schema validation, runtime identity, SafePath, locks,
and an atomic write. Unsupported inventory versions, malformed YAML, unknown fields, duplicate records, and conflicts
fail closed instead of overwriting the prior file.

Inventory lives in `~/.kyrbis/state/tools/inventory.yaml` (schemaVersion 1). It is device-local evidence, not a
shared tool registry, a durable authorization, a project Memory fact, or backup/sync content. `detected` records an
observed executable, dependency declaration, or advertised capability; only real use, host evidence, or an explicit
`record` represents verification. Machine PATH, project dependency, and host-scoped MCP evidence stay separate and
are never inferred from each other. Tokens, credentials, complete environment variables/PATH, raw output, and private
connection strings are not stored.

MCP/skills/applications/providers/apiTools use `--evidence <json>` together with a specific `--host <id>`. Without
that bounded current evidence, host channels remain `unknown` and cannot be marked missing. Only an actually
advertised capability paired with `authorizedRuntime: false` becomes `blocked`. Installation, service startup,
credential inspection, client configuration mutation, and remote writes are deliberately outside these commands.

## Task: the long-running task ledger with acceptance criteria

```text
task init        Create the goal, acceptance items, and initial next step (--accept may carry {description,verifier} JSON to pre-bind)
task status      View a single task or all tasks
task ready       Read-only list of open tasks whose blockers are all complete; never auto-starts
task checkpoint  Append completed items, decisions, open items, and the next step
task accept      Update acceptance items; --verifier pre-binds a mechanical verifier, --description invalidates old evidence
task depend      Set blockedBy dependencies; missing/self/cyclic/cross-project fail closed
task verify      Run the mechanical verifier matching the pre-bound one and bind evidence
task close       Complete the task through the gate, or record a blocked state
```

Tasks accept only schemaVersion 4 records in the independent `tasks/` root of the central project store;
v3 and earlier are rejected. `task verify` must match the pre-bound verifier; it can prove that a specified
command/test succeeded, or that a file/diff was read and summarized;
evidence is bound to the task, criterion, HEAD, workspace, and scope at that moment. It cannot judge whether
free-text acceptance items are semantically related to the evidence, and it is not a signature or tamper-proofing
mechanism. High-risk predicates should be owned by the user, CI, or the host. A Task can enter `complete` only
through the acceptance gate, and concurrent modifications use the shared task lock.

## Audit: restricted metadata, not a full recording

```bash
krx audit record --payload-file /absolute/event.json --json
krx audit list --json
krx audit summary --json
krx audit maintain --json
krx audit archive --before 2026-08-01
```

`audit record` is a Host-neutral explicit entry point, not an automatic hook. The schema accepts only trace,
operation, policy decision, duration, result, artifact digest, and optional token/cost; it rejects raw prompts,
model outputs, tool arguments, and unknown fields. `audit maintain` reports retention candidates read-only;
`archive` generates a proposal by default and moves complete day files only with an explicit `--apply`. Event
authenticity remains the responsibility of the host or external attestation. The local ledger records "someone
reported it this way", not "it actually happened this way".

## Paths and environment variables

| Variable | Purpose | Default |
| --- | --- | --- |
| `HARNESS_HOME` | User-data root holding state, rules, and memory (no distribution content) | `~/.kyrbis` |
| `HARNESS_STATE_HOME` | Mutable runtime state (Task ledgers, indexes, audit) | `~/.kyrbis/state` |
| `HARNESS_MEMORY_HOME` | Cross-project personal Memory | `~/.kyrbis/memory` |
| `HARNESS_PROJECT_MEMORY_STORE` | Central project Memory store | `~/.kyrbis/project-memory` |
| `HARNESS_PERSONAL_HOME` | Personal rules and Repository Map | `~/.kyrbis/rules` |
| `HARNESS_REPOSITORY_ROOT` | Root of the local repository collection | `~/git-repo` |
| `HARNESS_OWNER` | Memory template owner | Current user |

Initialization, Memory write commands, and coordinated Task and index writes share the memory-root lock.
`route`, queries, checks, proposals, and maintain stay read-only. Locks only provide mutual exclusion between
CLI processes; they do not elevate Markdown guidance into permission enforcement, and they do not replace the
host sandbox.

Commands and options evolve across versions; run the corresponding `--help` before an operation, and machine
integrations should prefer `--json` and the version fields.
