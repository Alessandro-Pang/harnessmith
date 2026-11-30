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
reachability — never by document counts. Schema-2 capture/shared scenarios in
the Host catalog are `inconclusive` until the Host state oracle reads the
central store; the deterministic eval carries their assertions meanwhile.
