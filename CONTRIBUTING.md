# Contributing

Thanks for helping improve Kyrbis. Keep changes small, portable, and evidence-backed.

## Development

Requirements: Node.js 24.12 or newer (the development toolchain pinned by `.nvmrc`), pnpm 10.13.0, and Git.
The distributed CLI itself runs on Node.js 22.20 or newer; CI exercises the minimum Node.js 22.20.0 and current
Node.js 24 releases.

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm run format
pnpm run preflight
pnpm run test:coverage
npm pack --dry-run
```

The final command verifies the npm distribution manifest; repository dependency and script workflows use pnpm.

Add or update tests for every behavior change. Installation changes should cover fresh install, conflict,
upgrade, rollback, restore, and uninstall paths as applicable. Changes under `template/` must keep the
host-neutrality test passing.

## Architecture boundaries

- Host identity metadata (canonical name, label, aliases, capabilities) belongs in
  `packages/cli/src/adapters/adapter-registry.ts`. Host paths, instruction file layout, environment variables, and ignore
  rules belong in `packages/cli/src/adapters/adapters.ts`. Instruction render shapes for markdown/mdc (and future formats)
  belong in `packages/cli/src/adapters/instruction-formats.ts`. Do not put host identity into `template/`.
- To add a built-in Adapter: register it in `packages/cli/src/adapters/adapter-registry.ts`, add an exhaustive path
  resolver in `packages/cli/src/adapters/adapters.ts`, then run `pnpm run eval:schema:generate` so
  `packages/evaluation/schemas/run.schema.json` `host.adapter.enum` is rewritten from the registry. Preflight runs
  `eval:schema:check` (and `pnpm run eval:schema:check`) to reject drift. Rely on
  `packages/cli/src/adapters/__tests__/adapter-conformance.test.ts` for shared lifecycle coverage. Do not add a dynamic
  plugin loader or Pack Registry.
- Runtime source is strict TypeScript under `packages/cli/src/`, `packages/krx/src/`, and
  `packages/shared/src/`. The last contains only host-neutral leaf primitives shared by the installer and Runtime;
  it must not import either consumer. Generated `dist/` files are build products: change the TypeScript source and
  run `pnpm run build`; never edit them directly.
- Evaluation code and catalogs belong to the private `packages/evaluation/` workspace. The package consumes only
  explicit CLI/KRX internal entrypoints; neither production package may import it. Evaluation source, tests,
  catalogs, schemas, calibration answers, and real evidence must not enter the production Runtime or the npm
  package; release fingerprints read catalogs from the release worktree.
  Run its focused regression with `pnpm run eval:check`.
- Project Memory has only the central-store layout defined in `docs/adr/0005-single-central-project-memory.md`.
  Checkout/Git/package/workspace evidence belongs in `packages/krx/src/lib/workspace/`; do not add legacy
  checkout-Memory fallbacks, migration commands, or compatibility forwarding modules.
- Biome is the shared formatter and linter, Knip rejects unreachable files or exports, and Secretlint scans
  source plus prompt/document surfaces for known credential formats. Domain implementations belong in
  responsibility directories rather than flat roots; preflight enforces this for Memory, Backup, and Codex Eval.
  Run `pnpm run format` after source changes; `pnpm run check` rejects quality drift before rebuilding the
  published runtimes. CI also runs `pnpm run quality:dependencies` to reject high-severity known dependency
  vulnerabilities.
- Markdownlint checks repository documentation. `scripts/preflight/preflight.ts` checks package and CLI contracts plus
  Harness document routing, frontmatter, relative links, template tokens, and host-neutrality.
- Vitest owns unit and integration tests. Its V8 gate covers imported runtime and release helpers; c8 merges
  coverage from the preflight and eval CLI subprocesses. Both thresholds are regression floors.
- Keep tests in the `__tests__/` directory nearest the module they exercise, such as
  `packages/cli/src/adapters/__tests__/`, `packages/krx/src/lib/memory/storage/__tests__/`, or
  `packages/evaluation/src/suites/__tests__/`. Package-level `__tests__/` subdirectories are reserved for
  cross-domain contract tests and shared fixtures. Script tests belong to the owning `scripts/**/__tests__/`;
  do not recreate a root `test/` directory. Changes to the embedded runtime require focused tests in the owning
  module; run the complete Runtime suite with `pnpm run test:harness`. End-to-end installation tests do not replace
  source-level command and library tests.
- `template/` is the portable Harness core and must not identify a specific host product.
- Stable installed-Agent rules go in the compact instruction template and routed Harness docs under
  `template/skills/krx-harness/docs`. Runtime backend data belongs under `assets/`; maintainer research and design
  records belong in the repository's `docs/design/` or documentation site, not in the distributed skill. Repository-only
  rules belong in root `AGENTS.md` or this guide.
- `.agent-docs` is non-authoritative memory, never the only source of project facts or rules. The personal
  overlay is user-owned and lives outside managed installation outputs.
- Prefer maintained libraries for generic infrastructure, but keep Harness domain rules local. Dependencies used
  only by the embedded runtime belong in `devDependencies` and must be bundled; Agent homes must not need a
  second package installation.

## Issue-to-release workflow

1. Start with one focused Issue containing the problem, scope, acceptance criteria, and relevant boundaries.
2. Create an Issue-linked branch named `<type>/<issue>-<slug>`, for example
   `feat/12-indexed-doc-search` or `fix/15-clean-temp-files`. `gh issue develop 12 --checkout
   --name feat/12-indexed-doc-search` creates and links it in one step.
3. Use Conventional Commits and open a Draft PR early. Keep `Closes #<issue>` in the PR body, complete every
   template section, and ensure the closing Issue number matches the branch.
4. Apply `enhancement`, `bug`, or `documentation` as appropriate; use `skip-changelog` only for changes that
   should not appear in generated release notes. Move the PR out of Draft after focused and full verification.
5. Squash-merge only after `PR Contract`, `CI Required`, review conversations, and acceptance criteria pass.
   The linked Issue closes through the PR keyword. Tagged publication verifies npm first, then creates the
   GitHub Release. The publish job uploads a registry clean-room report that binds official metadata,
   integrity, provenance, downloaded bytes, and isolated smoke results to the exact tag; `CHANGELOG.md`
   remains a fixed pointer rather than accumulating release history.

Commitlint enforces Conventional Commits through the Husky `commit-msg` hook. The `pre-commit` hook checks
staged code and documentation; `pre-push` runs the full `pnpm run preflight`. The exact branch contract is:

```text
^(?:feat|fix|docs|refactor|perf|test|build|ci|chore|revert)\/(\d+)-[a-z0-9][a-z0-9-]*$
```

This means `<type>/<issue-number>-<kebab-case-goal>`. `main`, `master`, `develop`, and branches under the
`dependabot/` prefix are exempt. The mechanical source is `issueBranchPattern` in
`scripts/preflight/branch-contract.ts`; `packages/cli/src/__tests__/docs/git-project-overrides-doc.test.ts` verifies
that this guide stays aligned with it.

`config/commitlint.config.mjs` additionally limits the header to 100 characters, requires `kebab-case` scope,
and rejects an empty subject. Before committing, inspect the resolved rules with
`pnpm exec commitlint --config config/commitlint.config.mjs --print-config json`. Passing validation does not
authorize commit, push, merge, rebase, publication, or branch deletion.
