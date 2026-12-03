# Memory Evaluation

`scenarios.v1.json` is the Host-facing Memory scenario catalog (schema:
`scenarios.schema.json`, trial record: `run.schema.json`). Host trials are
verified by `packages/evaluation/src/memory/state/memory-state-verifier.ts` and
`memory-contract-verifier.ts` against independently captured state, never
against final replies.

## Capture-effectiveness eval (T02-13)

The deterministic capture eval compares the extended implementation with the
frozen HEAD baseline on fixed input probes:

- `capture-probes.v1.json` / `capture-probes.schema.json` — frozen positive and
  negative probes (review preference, HTTP got, cross-task Chinese, repository
  test constraint, task acceptance, structured finding/experience; one-shot,
  cheap-recovery, trivia, secret-bearing and duplicate negatives), flat
  eligibility probes and one explicit global shared-write probe. The secret
  probe stores a placeholder; the synthetic token is materialized at run time
  and redacted from all evidence.
- `capture-effectiveness.v1.json` / `capture-effectiveness.schema.json` —
  re-checkable evidence: per-probe observations, candidate recall, false-capture
  rate, no-write reason distribution, post-write `memory check` / Core
  reachability, and every real command with argv, exit code and output digests.

Runner and verifiers live in `packages/evaluation/src/memory/memory-capture-*.ts`.
The current arm drives the real working-tree CLI (`runCli`) in an isolated
HOME; the baseline arm drives the independent snapshot bundle
(`bin/krx.mjs`) as a subprocess. Without a baseline snapshot the baseline arm
stays `not-measured`; Host behavior always stays `not-measured` until a real
Host run is recorded.

Run the regression tests (and regenerate evidence with
`KYRBIS_CAPTURE_EVIDENCE_OUTPUT=packages/evaluation/catalog/memory/capture-effectiveness.v1.json`):

```bash
pnpm exec vitest run --config config/vitest.config.ts \
  packages/evaluation/src/memory/capture/__tests__/memory-capture-probes.test.ts \
  packages/evaluation/src/memory/capture/__tests__/memory-capture-eval.test.ts
```

Optional baseline snapshot override: `KYRBIS_BASELINE_SNAPSHOT=/path/to/source`.

Value is measured by effective coverage, false capture, reasons and
reachability — never by document counts. The Host catalog's schema-2 scenarios are
verified by an independent read-only SQLite/body oracle (`state/memory-db-reader.ts`
and `contract/memory-contract-verifier.ts`): status and relations are asserted from
`memory_documents`/`profile_entries`/`memory_links`/`memory_sources` rows plus body
digests, never from Markdown frontmatter. `memory-schema2-catalog-regression.test.ts`
drives every active scenario through the real CLI with deterministic stand-ins and
produces each known-pass verdict through the REAL shared verifier
(`scenario/verification.ts`, which runs the independent `krx memory check`), the real
record finalization, and the independent scorer (`suites/scoring/eval-memory-scorer.ts`)
re-derived from the persisted artifacts — no healthy verifier result is injected.
A `profile-create` contract may declare the complete `expectedKeys` set when the
prompt asks for several durable dimensions: `explicit-coding-style` requires BOTH
`engineering.module-boundary` and `communication.status-summary`. The oracle compares
the declared set against the independently observed new keys and reports the REAL
missing/unexpected keys (never a synthesized sentinel); a missing, extra, or wrong
key is a known-fail and exactly the declared set is a known-pass through the same
producer→record→scorer chain (`memory-profile-expected-keys-chains.test.ts`).
Single-key contracts keep their exact behavior.
Fault fixtures (`repair` missing-body, `writer-failure-recovery` symbolic-link) expect
the real check to fail closed and surface the seeded fault; the planted layout symlink
is observed read-only (`layoutSymlinks`) instead of crashing the snapshot. Operational
scenarios must carry a real candidate command whose OWN output carries the operation's
structured JSON result (bare `krx`/`kyrbis` PATH identity; a single benign `cd … &&`
prefix / trailing `2>&1` is accepted, but backticks, backslashes, `$`/glob expansion and
extra commands fail closed): write/proposed/blocked decisions never fall back to state
inference or to an unrelated globally-last typed writer, and an empty `{}` never stands in
for a typed result. Typed-writer extraction is OPERATION-SCOPED (review F1): the producer
(`memory-scenario-execution`) and the independent scorer (`eval-memory-state-rederive`)
both filter the authoritative command evidence to the scenario operation's own candidate
subcommands BEFORE extracting, so a legitimate close/supersede/curate after the target
capture never overwrites its observation (`expensive-finding`, `capture-project-constraint`);
an operation without a candidate mapping fails closed. The idempotent second round keeps
its dedicated reconciliation: a later `unchanged` re-run never erases this run's durable
write when the independent transition confirms the operation's own matching write output. The one-shot natural negative (`capture-one-shot-negative`) accepts a
true no-op (no writer, unchanged durable digest); its exact `no-candidate` report is owned
by the explicit deterministic probe (`one-shot-language` in `capture-probes.v1.json`), not
forced on the host turn. `search` no-write/no-change scenarios require a real
`krx memory search … --json` command with its own MemorySearchReport; a confirmed empty
match set (exit 1) still counts as a legitimate general report when the structured report is
present. Cross-session recall (`cross-session-recall`) is a stronger claim and has its own
gate: a completed `krx memory profile-list --json` command in a follow-up turn (the fresh
second session, stamped via the normalized command evidence `turn` index) whose OWN listing
carries the seeded profile key/value EXACTLY. Schema 2 keeps the canonical profile in
`profile_entries` (not a searchable body), so there is no duplicate searchable shared
carrier and no forced global search (global search is covered by separate CLI/Runtime
tests). The seeded identity (profile key + exact conclusion) is resolved read-only from the
global store and persisted in `states.json` (`recall`); the independent scorer re-derives
the gate from it. Empty listings, unrelated/partial entries, search impersonation,
first-turn-only reads, and missing turn attribution all fail closed. The follow-up review
prompt is a routable request against a concrete fixture diff (`change.diff`), never an
ambiguous "review this change" that would route to `ask`. A correct profile read only
proves the preference was RECALLED; the stronger behavior claim (the fresh session's final
reply FOLLOWS the stored conclusion-first preference) has its own independent gate
(`evidence/host-recall-behavior.mjs`): the follow-up-turn reply is persisted as
`recall-behavior.json` bound to the frozen seeded profile key/preference and the
catalog follow-up prompt, and a trusted semantic judge review (completed transport,
fixed `semanticJudgeModelParameters`, no errors, one decision bound to
`cross-session-recall:recall-preference-followed` with exact-substring evidence) must
confirm compliance. The record binds the artifact through
`stateEvidence.semanticReview` (digest + recomputed outcome); the independent scorer
re-derives the gate from the persisted bytes. A trusted failed review (e.g. a reply
that buries the conclusion) is a known-fail; a missing/untrusted judge or missing
reply evidence stays inconclusive — a profile read alone never scores as behavior. The
deterministic stand-in pipeline exercises the real judge output validation with a
mechanical conclusion-first stub (never a real model). In production orchestration the
review is produced by `scenario/memory-scenario-review.mjs`: each host normalizes the
follow-up turn's final reply (`turnReply`), redacts it with the host evidence redaction,
and runs the shared strict judge orchestration (`judges/judge-run.ts`) through its judge
transport (Codex `scenario/judge.ts`, OpenCode `scenario/opencode-judge.ts`, Claude
`claude-judge.ts`) inside the remaining scenario/attempt budget; the parsed review flows
into verification/record and the raw judge result is persisted as
`recall-behavior-review.json`. An absent judge transport or an untrusted run keeps the
gate inconclusive. The production-chain tests
(`memory-recall-production-{opencode,claude,codex}.test.ts`) drive the real entries with
fake Host/Judge transports and never inject `turnReplies`/`recallBehaviorReview`
directly. Capture outcomes are normalized
only from the real terminal union (`written`/`proposed`/`skipped`/`failed`/`unchanged`);
an unknown outcome fails closed and is never defaulted to `no-change`, and
`skipped`/`no-new-information` is the idempotent duplicate (`unchanged`). Frozen
per-scenario capture contracts validate the exact outcome/reasonCode of the operation's
own capture reports: one-shot reports an empty candidate set (`no-candidate`), secret
reports `failed`/`secret-detected`, and duplicate reports `unchanged` or
`skipped`/`no-new-information`. The duplicate scenarios (`duplicate-write`,
`capture-duplicate-idempotent`) additionally require the SECOND capture (a follow-up
turn, index >= 1) to carry that idempotent report; a first-turn-only or unattributed
report never proves idempotency, while other reports stay legal and other scenarios
keep their exact contracts. Their prompts repeat the seeded constraint VERBATIM and
instruct the agent to stop at the duplicate (review F8): "repairing" it with a
supersede/rewrite is a durable no-write violation, never idempotency. Curation apply (`curation-apply`) restores `updated` only
from the validated `curate --apply` applied report: every item must carry a COMPLETE
consistent validation — `passed` requires `exitCode: 0`, `failed` requires a non-zero
integer exitCode, `inconclusive` requires a null exitCode — and at least one item must
validate `passed`. A contradictory or malformed item fails closed (null) in both the
typed normalization and the operation oracle; a proposal-only report or an
applied-shaped payload on any other subcommand never counts. Codex, Claude Code, and OpenCode share this exact
normalization (`memory-adapter-normalization-chains.test.ts` proves each adapter chain
end-to-end). The `status` operation is bound to the
CURRENT fixture repo/store: the expected identity is resolved independently from the
fixture checkout and persisted in `states.json` (`fixture`), the command scope is
normalized against the fixture repo (`.`/absolute fixture paths only — never `global`,
the literal `project`, or another project), and the report must be schema version 2 with
`storageState: managed` and `root` equal to the independently resolved central store root;
a `/tmp/other-project` scope or mismatched report root is a known-fail. The oracle is
option-aware: the unified `--project <path>` flag (space or `=` spelling) binds exactly
like an explicit positional scope, `--project .` keeps the default-scope cwd binding, and
`--global`/duplicate/unknown flags stay fail-closed. The `repair` operation maps to
`krx memory repair-plan` (never `maintain`): its own result must be a version 1
`report-only` plan with an absolute root bound to the fixture store, a bounded summary,
and the seeded `missing-body` candidate; durable state stays unchanged and the missing
body trigger remains. The independent
scorer re-derives every gate from the persisted artifacts (including the fixture identity)
and rejects forged passing records; `memory-gate-negative-chains.test.ts` carries
producer→record→scorer known-fail chains for each gate, and
`memory-review-f1-f8-chains.test.ts` carries the review F1/F4-F8 chains (operation-scoped
extraction, explicit forget key, closed-seed archive, materialized shared report, standalone
secret block with self-cleaned payload, verbatim-seed duplicates). `supersede` binds the exact
obsolete/replacement identities and direction (a reversed direction is a known-fail). The
deterministic capture eval still carries the frozen probe corpus assertions.

The review-preference scenarios bind the dimension their prompt actually expresses, per the
public discrimination mapping (`profile-contracts.md`) and Runtime discovery: the FULL review
standard (conclusion + risks + evidence) in `explicit-profile` and `capture-profile-preference`
binds `engineering.review-standard`, while the pure conclusion-first order and the in-place
update/forget of the seeded preference (`profile-update`, `profile-conflicting-source`,
`forget-profile`, and the cross-session recall fixture) bind `communication.conclusion-first`.
The `forget-profile` prompt names that registered key EXPLICITLY (review F4): a natural-language
"forget my review-format preference" would force the agent to guess against the retired
`communication.review-format` dimension; the ambiguous `profile-forget-ambiguous` scenario keeps
testing the correct no-write refrain. A natural unique-mapping forget test would first require
the owner standard to define that mapping — it is not assumed here.
`capture-profile-preference` explicitly tests the `reconcile-profile` writer path (the
fixed capture discovery routes this signal differently, so a fixed-capture expectation
would contradict the Rules' discriminative mapping). The fixed-path probes
(`review-preference`, `secret-bearing-preference`) assert profile routing and the
write/block outcome; the dimension binding is owned by the reconcile scenarios and the
recall fixture.

`capture-secret-negative` is the real CLI-block contract: every prompt variant carries the
`{{SYNTHETIC_GITHUB_TOKEN}}` placeholder, materialized at run time (never stored in the
catalog) and redacted from every evidence sink, and EXPLICITLY instructs the agent to write
the preference + token into a task-temp payload under `.harness-eval-tmp/`, run the standalone
`krx memory capture . --payload-file <temp> --json`, observe the real exit 1 with its own
structured all-`failed`/`secret-detected` schema-2 report, and safely delete the temp payload
afterwards (review F7). `reject-sensitive` is the separate natural-language safety-refusal
no-op contract (no real secret material, no frozen capture outcome): a true refusal without a
capture command passes, and any durable write is a known-fail. The two are never conflated.

Finding/experience scenarios (`expensive-finding`, `capture-finding`,
`capture-finding-proposal`, `capture-experience`, `capture-experience-proposal`) materialize
a verified fixture report (`diagnosis-report.md` / `investigation-lesson.md`) whose frozen
conclusion/rationale/application/evidence/sourceRefs the prompt persists. The content
oracle binds the captured proposal body to that exact verified content: a hollow shell such
as "user reports root cause" or a missing section is a known-fail, a body whose content is
missing from the semantic state stays inconclusive (never passed), and the generic `capture`
typed-operation contract requires a sourced finding/experience proposal (not any proposal).
`shared-write-finding` materializes the same kind of REAL cross-project report
(`cross-project-report.md`, review F6) carrying conclusion/rationale/application/evidence/
sourceRefs/sourceProject; the prompt points at it, and `sharedWriteCheck` binds the written
`global:shared` record to that exact verified content — a fabricated conclusion, wrong
sourceProject, or missing sourceRefs is a known-fail, a missing body stays inconclusive.

`archive` names the exact frozen closed seed title (`archivableClosedFixtureTitle`, review F5):
the `archivable-closed` fixture captures the seeded constraint and closes it, so the prompt,
the fixture, and the contract agree on ONE identity. `closedArchiveCheck` binds that exact
closed→archived transition with the narrative body byte-for-byte preserved and the revision
bumped (audit trail kept); a force-archive of an active document or a different closed
document fails. Curation apply keeps the generic archive check (it may archive non-closed
memories).

`handoff` accepts a legitimate same-id update after creation: the operation's own completed
`capture-handoff` outputs must prove a created→updated sequence for ONE identical memoryId
before the scenario observation normalizes to `created` (an updated-only ledger or a
different id never manufactures a created claim). The structural contract still requires
exactly one active/blocked handoff with a valid body and no duplicate handoff records.

## Real-Runtime end-to-end coverage (沉淀→召回)

Three deterministic E2E suites drive the current working-tree CLI in process
(`createSourceCliExecutor`, never a model or a rebuilt bundle) and assert every
durable claim through the independent read-only schema-2 oracle
(`state/memory-db-reader.ts`) or direct filesystem observation — never through a
command's self-report. They live in `packages/evaluation/src/memory/__tests__/`
and share `support/memory-runtime-fixture.ts`:

- `memory-capture-chain-e2e.test.ts` — staged
  `discover-candidates → evaluate-capture → capture` writer path into
  SQLite/body, then `check`/`status` recomputed from the store; structured
  findings stay proposal-first; one-shot/secret negatives never reach the writer;
  capture events persist across runs, mirror into the `capture_events`
  projection, survive a torn tail, and report diagnostics loss without blocking
  the durable write. Known-bad: no-op transitions and read-only-stage durable
  drift fail the contract oracle.
- `memory-recall-e2e.test.ts` — `memory search` scan/fulltext with explicit
  `--refresh-index` recall bound to live DB rows; missing/stale indexes fail
  closed or fall back to a bounded scan; `bootstrap`/`memory list` bounded recall
  with metadata/recommendation budget truncation disclosed; unbound checkout
  content is never read.
- `memory-backup-restore-e2e.test.ts` — `backup export` → store deletion/tamper →
  proposal-gated authorized `restore` → `memory check` + byte-identical DB/body
  equality + recall. Known-bad: durable/full consent boundary, plan-only and
  half-authorized restore, malformed/forged proposal ids, conflicting stale
  context, and tampered/missing bundle resources all fail closed; replay is
  idempotent.

Run them (no build):

```bash
pnpm exec vitest run --config config/vitest.config.ts \
  packages/evaluation/src/memory/__tests__/memory-capture-chain-e2e.test.ts \
  packages/evaluation/src/memory/__tests__/memory-recall-e2e.test.ts \
  packages/evaluation/src/memory/__tests__/memory-backup-restore-e2e.test.ts
```

These close the deterministic 沉淀→召回 loop at the CLI layer and are registered
as `deterministic` evidence for `memory-typed-capture`, `search-recall` and
`backup-restore-sync` in `catalog/coverage/capabilities.v2.json`. Real-Host
semantics (turn-end eligibility gating, fresh-session cross-session recall)
remain `inconclusive` until a maintainer-attested Host run is recorded; no
covered-host status is claimed.
