import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  test: {
    environment: 'node',
    globalSetup: [fileURLToPath(new URL('./vitest-global-setup.mjs', import.meta.url))],
    include: [
      'packages/cli/src/**/__tests__/**/*.test.ts',
      'packages/krx/src/**/__tests__/**/*.test.ts',
      'packages/shared/src/**/__tests__/**/*.test.ts',
      'packages/evaluation/src/**/__tests__/**/*.test.ts',
      'scripts/**/__tests__/**/*.test.ts',
    ],
    pool: 'forks',
    // Coverage instrumentation plus full-suite SQLite/Host process load can exceed 30s on real
    // contract tests. Keep every assertion running with a bounded two-minute timeout instead.
    testTimeout: 120_000,
    hookTimeout: 120_000,
    coverage: {
      provider: 'v8',
      include: [
        'packages/cli/src/**/*.ts',
        'packages/krx/src/**/*.ts',
        'packages/shared/src/**/*.ts',
        'packages/evaluation/src/scenarios/finalization/finalization-artifacts.mjs',
        'packages/evaluation/src/scenarios/finalization/finalization-logic.mjs',
        'packages/evaluation/src/memory/state/checkpoint-idempotency.mjs',
        'packages/evaluation/src/memory/commands/memory-output.mjs',
        'packages/evaluation/src/memory/state/memory-snapshot.mjs',
        'scripts/release/package/npm-tarball.ts',
        'scripts/release/package/package-smoke.ts',
        'scripts/preflight/docs/preflight-docs.ts',
        'scripts/preflight/preflight-git.ts',
        'scripts/release/release-attestation.ts',
        'scripts/release/release-finalize.ts',
        'scripts/release/release-publish.ts',
        'scripts/release/release-state.ts',
        'scripts/release/release-version.ts',
      ],
      exclude: ['**/__tests__/**'],
      reporter: ['text', 'json-summary'],
      thresholds: {
        lines: 85,
        functions: 91,
        branches: 76,
        statements: 83,
        'packages/cli/src/**': {
          lines: 74,
          functions: 84,
          branches: 60,
          statements: 72,
        },
        'packages/cli/src/shared/safe-path.ts': {
          lines: 94,
          functions: 100,
          branches: 83,
          statements: 92,
        },
        'packages/cli/src/installation/install/install.ts': {
          lines: 72,
          functions: 91,
          branches: 60,
          statements: 72,
        },
        'packages/cli/src/installation/lifecycle/lifecycle-transaction.ts': {
          lines: 97,
          functions: 100,
          branches: 80,
          statements: 92,
        },
        'packages/cli/src/installation/operation-lock.ts': {
          lines: 100,
          functions: 100,
          branches: 100,
          statements: 100,
        },
        // Floors track measured coverage with a small margin; the previous 54/39/31 let the Harness
        // runtime fall below the areas nested inside it.
        'packages/krx/src/**': {
          lines: 90,
          functions: 95,
          branches: 83,
          statements: 88,
        },
        'packages/krx/src/commands/**': {
          lines: 83,
          functions: 89,
          branches: 76,
          statements: 80,
        },
        'packages/krx/src/lib/**': {
          lines: 95,
          functions: 100,
          branches: 86,
          statements: 92,
        },
      },
    },
  },
});
