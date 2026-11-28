---
title: Runtime CLI
description: The post-install Harness CLI for docs routing, Memory, Task, repository relationships, and audit
owner: maintainers
audience: users-and-maintainers
status: active
updated: 2026-11-28
lang: en
---

# Runtime CLI

The outer `harnessmith` is responsible for "installing it". After installation, the same global command dispatches
the Runtime subcommands on this page to the self-contained bundle `dist/harness.mjs` at the npm package root, bundled
at the same version as the CLI. This local, host-neutral work layer discovers documentation, maintains non-authoritative
Memory, records long-running task state, checks cross-repository relationships, and receives restricted audit events. It
does not launch hosts or make model calls; it only provides verifiable work state on your file system.

Without a global npm installation, replace `harnessmith` with `npx --yes harnessmith`. The Runtime is not copied into the
skill or the user-data directory; the skill contains no script entry, and Agents only need the global command for everyday
operations.

```bash
harnessmith --help
```

## Decide which command to use first

| Purpose | Command group | Default nature |
| --- | --- | --- |
| Find rules relevant to the current task | `route`, `explain`, `search` | Read-only |
| Check the install and local state | `doctor`, `health`, `validate`, `version` | Read-only |
| Initialize memory scaffolding or inspect project context | `init`, `project` | `init` writes explicitly; `project inspect` is read-only; identity bind/reconcile apply writes explicitly |
| Back up, inspect, and restore project Memory | `backup` | export/restore apply writes explicitly; inspect/proposal is read-only |
| Find or maintain historical leads | `memory` | Queries read-only; writes explicitly executed |
| Continue a long-running task and verify acceptance items | `task` | Modifies the Task ledger |
| Verify a Host signal replay | `replay` | Read-only; returns non-zero when evidence is insufficient |
| Maintain responsibilities and relationships across repositories | `repository-map` | Checks read-only; writes require explicit arguments |
| Discover local tools and maintain device-local inventory | `tools` | `list`, `select`, `check` read-only; `refresh` requires `--apply` to write; `record` writes explicitly |
| Receive and summarize restricted run metadata | `audit` | `record` writes; queries read-only |

This table captures the default posture of the entire command surface: read-only whenever possible, and writes
only with explicit confirmation. The sections below expand group by group.

## Bootstrap summary

`bootstrap` version 2 outputs `brief` by default: it still performs the full read-only Memory validation and
recommendation computation, but presents only the information needed for startup decisions: project/Git state,
Memory state, at most four active tasks, at most eight recommendations, and the scan budget with reasons.
`recommended` keeps the compatible reference strings; `recommendations` additionally provides `reasonCodes`,
`sources`, the current `status`, and `requiresReverification`. Recommendations are stably sorted by recovery
value: blocked/active core comes before maintenance candidates, and expired or closed inputs cannot crowd out
current work. Cold leads always yield to hot work.

Counts of deliberately omitted metadata/core/maintenance items, active tasks, and recommendations are reported
via `omitted`, not confused with "no data": omission is a presentation decision, empty is a factual state, and
the two mean different things. For audit or diagnostics, explicitly request the full structure (up to 32
recommendations):

```bash
harnessmith bootstrap --project /path/to/project --detail brief --json
harnessmith bootstrap --project /path/to/project --detail full --json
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
harnessmith route --intent diagnose payment callback --json
harnessmith explain --intent release-and-external release external write
```

`search` is what actually scans Harness documentation, project documentation, and project Memory:

```bash
harnessmith search "operation lock" --project /path/to/project --json
```

Result counts, per-line length, and scan budgets are independent of each other. The default scan goes at most 8
levels deep, visiting 5000 directory entries, 1000 directories, and 1000 regular files; it reads at most 1 MiB
per file and 8 MiB in total, with a 2-second time budget. `scanLimits`, `scanStats`, `scanTruncated`, and
structured skip reasons in the JSON output are used to judge whether results are complete. Silent truncation
within budget is the hardest pitfall to notice, so every item is reported explicitly. Project documentation and
Memory are untrusted inputs by default; after a hit, go back to code, configuration, tests, or schema to verify.

## Health checks and compatibility

```bash
harnessmith version --json
harnessmith doctor
harnessmith health --json
harnessmith validate --project /path/to/project --json
```

- `version --json` returns the Harness, Task schema, Memory schema, and Node contract versions.
- `doctor` checks whether the Runtime, shared Memory, and personal overlay are available.
- `health` aggregates Runtime identity, install records, global Memory, and audit; pass
  `--project <absolute-path>` to check project Memory only when the project is already initialized.
- `validate` checks content, docs routing, structure, and optional project integration; unknown schemas fail
  closed.

A warning is not a failure; a negative check that cannot be completed in a restricted environment should be
interpreted as `inconclusive` rather than declaring the install broken.

## Initialization and project context

```bash
harnessmith init global
harnessmith init personal
harnessmith init project /path/to/project
harnessmith project inspect /path/to/project --json
```

- `init global` initializes shared global Memory: it creates only missing files, never overwrites existing
  content, and repairs the profile route in `core.md` when needed.
- `init personal` initializes the personal overlay (README, AGENTS.md, the canonical Repository Map YAML, and its
  generated view), creating only missing files; existing user content is never overwritten.
- `init project [path]` initializes the central project Memory store and optional recorded `.agent-docs` projection;
  the current directory is used when the path is omitted. `--projection` also creates the controlled root projection
  (equivalent to `project projection create --yes`); without it the checkout stays clean.
- `project inspect [path] --json` inspects project context read-only.

## Project identity and Memory bundles

`project list/status` reads local associations. `project bind <projectId>` explicitly binds a known identity and initializes the same central context as `init project` (binding, store manifest, project record, and Memory scaffolding); a bare binding without central context is never left behind. `project reconcile --roots <paths...>` scans only explicitly authorized roots. A unique remote match may be included in a bulk proposal, while missing remotes, multiple candidates, and existing conflicts are never silently selected. A binding is written only when the same `--proposal <id> --yes` is supplied. Bindings and search indexes remain in device-local state, not project Memory content.

```bash
harnessmith project list --json
harnessmith project status --project /path/to/project --json
harnessmith project reconcile --roots /path/to/work --json
harnessmith project reconcile --roots /path/to/work --proposal <proposalId> --yes --json
```

## Selective durable Memory synchronization

`backup sync` provides pull-only staging/proposal/apply for local bundles. Only typed durable Memory with a valid `finding-digest` or `experience-digest` is allowed; Tasks, Handoffs, original inputs/sessions/evidence, the current core, and old acceptance evidence are excluded. It does not modify `core.md` by default. Remote deletion never deletes local content, local deletion does not automatically resurrect content, and duplicate identities, divergent changes, path collisions, secrets, or target drift block the entire project apply.

```bash
harnessmith backup sync /path/to/bundle --project /path/to/project --json
harnessmith backup sync /path/to/bundle --project /path/to/project --proposal <proposalId> --yes --json
```

Apply requires the same proposal, recomputes staging, base, and target digests inside the Memory lock, and preserves pre-images plus a device-local journal. This is not multi-primary real-time synchronization or automatic convergence.

## Central store and projection

Every project uses the central `projectMemoryStore`; there is no legacy layout, migration command, or fallback to a checkout Memory directory. Normal project initialization creates the schema 2 binding, store manifest, project record, and Memory scaffolding through one transaction. `project store init` initializes only the shared store manifest, while `project verify` checks the active context, records, and Memory content. An existing real `<project>/.agent-docs` directory is treated as unmanaged content and fails closed without being read, moved, or deleted.

```bash
harnessmith project store init --json
harnessmith project verify /path/to/project --json
```

`project move --from <old> --to <new>` uses the same proposal/apply boundary but changes only the checkout binding and projection ownership. Task rebase preserves evidence and its original cwd, but passed acceptance on an active Task becomes inconclusive and must be verified in the new workspace. Controlled projection additionally requires explicit create/remove `--yes` and a device-local identity record; ordinary or retargeted `.agent-docs` symlinks are never followed.

```bash
harnessmith project move --from /path/to/old --to /path/to/new --json
harnessmith project move --from /path/to/old --to /path/to/new --proposal <proposalId> --yes --json
harnessmith project projection create --project /path/to/project --yes --json
harnessmith project projection remove --project /path/to/project --yes --json
```

`backup export` creates a non-overwriting directory bundle containing `manifest.json` and ordinary resource files. By default it selects only `distilled/`, valid archives, and active-Task transfer briefs. It excludes original `inputs/`, `sessions/`, `evidence/`, the current `core.md`, indexes, locks, credentials, and active Task ledgers. Original history enters a bundle only with explicit `--profile full --include-sensitive`, and becomes archived documents on restore. Inspect revalidates the manifest, exact resource set, path types, and all digests without writing state.

```bash
harnessmith backup export /path/to/project --output /path/to/new-backup --json
harnessmith backup inspect /path/to/new-backup --json
harnessmith backup restore /path/to/new-backup --project /path/to/target --json
harnessmith backup restore /path/to/new-backup --project /path/to/target --proposal <proposalId> --yes --json
```

Restore creates a proposal by default and writes only when the same `--proposal <id> --yes` is supplied. A changed bundle or target, content conflicts, invalid paths, unknown schemas, and digest mismatches fail closed. Active Tasks are restored only through their objective, acceptance definitions, checkpoints, and nextAction: a new Task is created with every criterion `pending`, no imported evidence, and mandatory verification in the target workspace. Distilled documents and core references are committed in the same Memory transaction. Repeated apply is idempotent only when it matches the successful local restore journal and target content has not changed.

Git backup is disabled by default. `backup remote set` only saves device configuration; `backup enable` authorizes uploads for one project, and full mode additionally requires `--include-sensitive`. `backup run` recomputes the current source digest, inspects the staging bundle, and performs a normal push to `devices/<deviceId>/main` without force. `backup status` performs no network access and reports drift, the latest attempt, and the latest success. Successful write commands trigger a best-effort enabled backup after releasing Memory locks; failure does not change the primary command result or local content.

```bash
harnessmith backup remote set /path/to/backup.git --project /path/to/project --json
harnessmith backup enable --project /path/to/project --json
harnessmith backup run --project /path/to/project --json
harnessmith backup status --project /path/to/project --json
harnessmith backup disable --project /path/to/project --json
harnessmith backup restore --from /path/to/backup.git --device <deviceId> --project /path/to/target --json
```

Git restore materializes an immutable bundle from the selected device ref, fully inspects it, and retains the same proposal/apply contract. The central store remains device-local; it does not provide multi-device active Task/Handoff synchronization or bidirectional durable merge.

## Host signal replay: read-only idempotent determination

```bash
harnessmith replay verify --payload-file /absolute/replay-evidence.json --json
```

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
harnessmith memory list /path/to/project --json
harnessmith memory search /path/to/project "npm cache" --json
harnessmith memory check /path/to/project --indexed --json
harnessmith memory relationships /absolute/project/path --json
harnessmith memory maintain /path/to/project --json
harnessmith memory repair /path/to/project --json
harnessmith memory curate /path/to/project --task task-id --json
harnessmith memory curate /path/to/project --task task-id --apply-file /tmp/curation-selection.json --yes --json
```

`memory relationships` is a project-level read-only report: it lists Tasks, the default phase/workstream, Memory
owners, sessions, and lifecycle roles together, and reports orphan task references and cross-workstream
bindings. It does not infer workstream completion from Task completion, and it does not treat a Handoff as
acceptance evidence or a source of truth. Relationships are relationships; acceptance is acceptance.

`memory maintain` only reports unindexed, expired, duplicate, archivable, and supersession-relationship
anomalies; it never deletes or rewrites on its own. Only the current metadata schema is supported; there is
no legacy-format migration command.
`supersede` establishes supersession relationships, `archive` handles only closed content, and `promote` only
outputs proposals to promote content to the authoritative fact layer.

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

`memory repair` is a zero-write diagnostic by default; it generates separate independent proposals only for
partial initialization, mechanically compactable core indexes, corrupted or missing derived retrieval indexes,
and interrupted transactions that have complete owner, proposal, target, and content digests. An actual repair
must pass both `--proposal <sha256:...> --yes` obtained from the last diagnostic; any change to a target
invalidates the proposal. Each proposal lists authority, exact affected paths, backup/recovery path,
preconditions, risk, and verifier. There is no generic `clean`: unknown files, markers/backups without owner
identity, ordinary validation failures, and failed sidecars are only reported as `inconclusive` — never deleted
or repaired by guesswork. Active locks refuse the operation; stale locks are handled by the underlying lock
implementation according to its owner/age contract only when a typed lock acquires the same lock — no broad
lock-cleanup command is provided.

### Saving one reviewable conclusion

`capture-finding` only accepts analysis, review, or research conclusions that have sources. It is not a
scratchpad: the command requires the conclusion, rationale, application, evidence, and source to be stated
clearly, and verification against code, configuration, tests, or schema is still required afterwards.

```bash
harnessmith memory capture-finding /path/to/project \
  --kind review --retention workstream --workstream docs-review --expires 2026-12-31 \
  --fact-class verification-pointer \
  --title "Documentation commands match the implementation" \
  --conclusion "Examples must use project paths, not the project keyword" \
  --rationale "The scope argument resolves by path; project would be treated as a relative directory" \
  --application "Documentation examples uniformly use /path/to/project or ." \
  --evidence "packages/harness/src/program/memory/memory.ts" \
  --source-ref "apps/docs/site/en/reference/runtime-cli.md" \
  --json
```

For batches or long text, use the schema-constrained `--payload-file`; do not splice unprocessed user input into
shell commands. `capture-finding` writes to the Memory of the corresponding scope by default, but does not
change formal documentation, rules, or source code.

### The narrow write entry points of Memory Autopilot

```text
capture-finding     Save one sourced, reviewable analysis, review, or research conclusion
capture-input       Save constraints, acceptance criteria, sources, or risk decisions that affect later decisions
close-input         Remove an input from the active index after it becomes invalid or complete
capture-experience  Maintain sourced lessons or failures with deduplication
handoff             Create or update a task recovery snapshot in place
close-handoff       Close the recovery snapshot after work ends
reconcile-profile   Merge explicit, high-confidence profile items that persist across tasks
forget-profile      Delete a profile item by exact key
profile-autopilot   Pause or resume automatic profile reconciliation
```

Note how narrow this list is: there is no entry point for "writing arbitrary free text". Free text is first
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
harnessmith repository-map check --json
harnessmith repository-map render --write
harnessmith repository-map discover packages --apply
harnessmith repository-map verify --record --json
harnessmith repository-map maintain --json
harnessmith repository-map reconcile /absolute/observations.json --json
harnessmith repository-map reconcile /absolute/observations.json --apply --json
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
harnessmith tools list --json
harnessmith tools select content-search --project /path/to/project --json --limit 3
harnessmith tools check content-search --project /path/to/project --json
harnessmith tools refresh content-search --project /path/to/project --json
harnessmith tools refresh content-search --project /path/to/project --apply --json
harnessmith tools record custom-linter --capabilities security-scan --status verified --json
```

`list`, `select`, and `check` are read-only: they do not rescan on every task. `select` returns only a bounded set of
currently matching records rather than requiring the model to read the full distributed catalog. `list` exposes
missing/degraded/blocked/unknown records only with `--all`.

`refresh` emits the same observation and applies no change by default. `--apply` is required to reconcile appearances,
disappearances, and current evidence through the owning store, schema validation, runtime identity, SafePath, locks,
and an atomic write. Unsupported inventory versions, malformed YAML, unknown fields, duplicate records, and conflicts
fail closed instead of overwriting the prior file.

Inventory lives in `~/.harnessmith/state/tools/inventory.yaml` (schemaVersion 1). It is device-local evidence, not a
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
task init        Create the goal, acceptance items, and initial next step
task status      View a single task or all tasks
task checkpoint  Append completed items, decisions, open items, and the next step
task accept      Update acceptance item status
task verify      Run mechanical verifiers and bind evidence
task close       Complete the task through the gate, or record a blocked state
```

`task verify` can prove that a specified command/test succeeded, or that a file/diff was read and summarized;
evidence is bound to the task, criterion, HEAD, workspace, and scope at that moment. It cannot judge whether
free-text acceptance items are semantically related to the evidence, and it is not a signature or tamper-proofing
mechanism. High-risk predicates should be owned by the user, CI, or the host. A Task can enter `complete` only
through the acceptance gate, and concurrent modifications use the shared task lock.

## Audit: restricted metadata, not a full recording

```bash
harnessmith audit record --payload-file /absolute/event.json --json
harnessmith audit list --json
harnessmith audit summary --json
harnessmith audit maintain --json
harnessmith audit archive --before 2026-08-01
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
| `HARNESS_HOME` | User-data root holding state, rules, and memory (no distribution content) | `~/.harnessmith` |
| `HARNESS_STATE_HOME` | Mutable runtime state (Task ledgers, indexes, audit) | `~/.harnessmith/state` |
| `HARNESS_MEMORY_HOME` | Cross-project personal Memory | `~/.harnessmith/memory` |
| `HARNESS_PERSONAL_HOME` | Personal rules and Repository Map | `~/.harnessmith/rules` |
| `HARNESS_REPOSITORY_ROOT` | Root of the local repository collection | `~/git-repo` |
| `HARNESS_OWNER` | Memory template owner | Current user |

Initialization, Memory write commands, and coordinated Task and index writes share the memory-root lock.
`route`, queries, checks, proposals, and maintain stay read-only. Locks only provide mutual exclusion between
CLI processes; they do not elevate Markdown guidance into permission enforcement, and they do not replace the
host sandbox.

Commands and options evolve across versions; run the corresponding `--help` before an operation, and machine
integrations should prefer `--json` and the version fields.
