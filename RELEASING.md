# Releasing

Publishing is a maintainer-authorized external write. Never publish only because a version file changed.

## One-time repository setup

1. Create the public source repository and configure `origin`.
2. Add `repository`, `homepage`, and `bugs` URLs to `package.json` using the real public location. Do not use
   placeholder URLs.
3. Enable private security advisories and required CI checks.
4. Configure npm Trusted Publishing for GitHub Actions with owner `Alessandro-Pang`, repository
   `kyrbis`, workflow `publish.yml`, environment `npm`, and the `npm publish` action. Protect the
   `npm` GitHub Environment and release tags with the repository rules appropriate for maintainers.

## Tag-triggered release

1. Commit all product changes first, ensure every merged PR has the correct Issue link and release-note label,
   check out `main`, and start the local version transaction with one of:

   ```bash
   npm run release -- patch
   npm run release -- minor
   npm run release -- major
   ```

   This requires a clean `main`, calls `npm version` without creating a commit or tag, runs preflight, and
   writes the exact reproducible npm
   candidate under ignored `.release/` state. A failure restores the versioned source files instead of leaving
   a half-bumped release.

2. Bind the release checks to the printed candidate, install the same file in a temporary home, and exercise
   install, status, restore, uninstall, personal overlay initialization, global and project memory, task
   completion, and multi-Agent rollback:

   ```bash
   export HARNESS_RELEASE_ARTIFACT=/absolute/path/to/release-candidate/kyrbis-x.y.z.tgz
   ```

3. For a changed behavior fingerprint, run every affected scenario in `packages/evaluation/catalog/behavior/scenarios.v1.json` against every
   real host required by the checked-in release policy. The current required host is Codex; Cursor, Claude
   Code, OpenCode, Kimi Code CLI, Zed Agent, DeepSeek Harness, and Pi Agent remain supported optional evidence. A rules/runtime/safety-boundary change invalidates the complete
   matrix; a scenario-only change invalidates that scenario. A metadata-only release may reuse fresh compatible
   records. Generate the evidence through the unified suite against the exact candidate, rather than treating
   hand-written standalone records as release proof:

   ```bash
   pnpm run eval:codex -- \
     --package-artifact "$HARNESS_RELEASE_ARTIFACT" \
     --expected-package-sha256 <sha256> \
     --model <model> \
     --output-dir /absolute/new/codex-eval-suite
   ```

   The suite preserves only redacted transcripts and bounded local artifacts, writes per-scenario schema 6
   `run.json` records with `recordType: host-evaluation`, and produces the schema 3 `suite-summary.json` required
   by the release gate. Each record binds the candidate tarball and complete scenario fingerprints printed by
   `pnpm run eval:fingerprint`, with one evidence-backed `pass-N` and `forbidden-N` assertion for every ordered
   condition. `eval:host --host <id>` is the generic equivalent; Core subsets from optional hosts cannot satisfy
   the Codex release gate. Point the diagnostic validator and gate at the resulting evidence, then prepare and
   finalize:

   ```bash
   export HARNESS_EVAL_RUNS_DIR=/absolute/new/codex-eval-suite
   pnpm run eval:validate
   pnpm run eval:gate
   pnpm run release:prepare
   npm run release -- finalize
   ```

   `release:prepare` copies `HARNESS_RELEASE_ARTIFACT` to a read-only private snapshot under ignored local
   `.release/` state, runs `release:check` against that exact candidate tarball, and preserves the verified
   artifact digest, behavior fingerprint, and compact Host matrix summary. An explicit `--package-artifact` or
   `HARNESS_RELEASE_ARTIFACT` replaces any older prepared state; only a run without either setting resumes the
   existing snapshot. Current releases require exact-artifact Host Eval coverage and set
   `inheritedBehaviorCoverageCount` to zero. Only the current schema 5 state and attestation are accepted;
   older states, inherited evidence, and legacy attestations fail closed. The state binds the full
   `preparedHead` commit. `finalize` verifies `main`, unchanged
   `preparedHead`, an absent target tag, and the allowed worktree changes before its first file write or Git
   mutation; revalidation on the same HEAD is deterministic. It then writes the bounded
   `release-attestation.json`, creates a Conventional Commit, and creates a signed `vX.Y.Z` tag. It does not
   push or publish.
   `release:check` invokes the same gate and fails when fresh, passing, maintainer-attested real-host records
   with compatible behavior are absent from any required-host-by-scenario cell. `release:quality` completes
   its offline checks before running `quality:dependencies` (`pnpm audit --audit-level high`); that last audit
   step requires network access and is not an offline verification. The result is a
   **maintainer-attested structure** check: local
   artifacts and digests cannot authenticate their provenance or prove that a real Host behaved as claimed.
   `run.example.json`, schema validation alone, and local unit tests cannot satisfy it; trusted proof requires
   external CI/attestation and evidence review.
4. Review the release commit and tag locally, then push the exact pair only with explicit authorization:

   ```bash
   git push --atomic origin main refs/tags/vX.Y.Z
   ```

5. `.github/workflows/publish.yml` triggers only on version tags. It verifies GitHub's signed-tag result,
   requires the tag commit to be reachable from `origin/main`, rebuilds the deterministic candidate, compares
   it to the committed attestation, and publishes that exact file through npm Trusted Publishing. After npm
   confirms the published version is visible, a separate least-privilege job creates the GitHub Release from
   merged PR labels and descriptions. The publish job has `id-token: write`, no npm token, and uses the protected
   `npm` Environment; only the final release job receives `contents: write`. GitHub OIDC publication of this
   public package produces provenance automatically. If GitHub Release creation fails after npm succeeds, rerun
   only the release job or create the release for the same verified tag; never republish the package.
6. Verify actual CI runs on every supported operating system and Node.js version. Workflow configuration
   alone is not evidence that the matrix passed.
7. Verify the npm package page, executable, README links, tarball contents, provenance statement, and
   clean-room installation.

The committed attestation is intentionally a small maintainer assertion, not raw Host evidence. Redacted
transcripts remain outside Git history. The signed tag and candidate digest make the assertion tamper-evident,
but they cannot independently prove that a third-party Host produced the reviewed artifacts.

`--accept-eval-risk` is an explicit maintainer exception, not a silent skip. Pass a JSON file that names the
authorized Host Eval gap, the artifact digest, and the package version. `release-attestation.json` then records
`coverage.missing` with the still-unmeasured requirement ids (for example `memory-operation:close-input`) so the
accepted gap is reviewable. The gate still requires `coverageCount === 0` for a risk-exception attestation; naming
the missing cells does not loosen that rule.

## Package smoke contract

`pnpm run release:package-smoke -- --artifact <npm-tarball>` defaults to a fully offline contract: it
extracts the exact tarball bytes, checks the manifest, exports, and bin mapping, symlinks the repository's
installed production dependencies, type-checks a clean TypeScript consumer, imports the public entry, and
stages an npm-style global prefix to exercise the real bin/PATH launcher and the embedded Runtime. The
default path never invokes npm and never contacts the registry; the publish workflow and the
`scripts/release/__tests__/package-artifact.test.ts` unit gate rely on this offline contract.

A real `npm install --global` of the tarball with a fresh cache remains available only as the explicit
`--online` opt-in, which resolves dependencies from the registry and requires network access:

```bash
node --import tsx scripts/release/package/package-smoke.ts --artifact <npm-tarball> --online
```

The post-publish `release:verify-registry` clean-room check is a separate, explicitly networked verification
of the bytes actually served by the registry; the offline smoke does not replace it.

## Local fallback

If Trusted Publishing is unavailable, `pnpm run release:publish` still resumes the prepared local snapshot after
an authentication failure and does not rerun the release checks. Direct worktree `npm publish` remains blocked.
The fallback is not the normal release path and does not replace registry clean-room verification.
