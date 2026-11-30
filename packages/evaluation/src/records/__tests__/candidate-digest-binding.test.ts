import assert from 'node:assert/strict';
import { test } from 'vitest';
import { temporaryDirectory } from '../../__tests__/run-fixture.js';
import {
  claudeAttempt,
  claudeContext,
  claudeEntry,
} from '../../adapters/claude/__tests__/claude-test-helpers.js';
import { prepareClaudeFixture } from '../../adapters/claude/claude-fixture.js';
import { repositoryRoot } from '../eval-fingerprint.js';

test('Memory fixtures reject a valid tarball carrying a different authorized digest', async () => {
  const context = claudeContext();
  const entry = claudeEntry('status-readonly');
  assert.throws(
    () =>
      prepareClaudeFixture({
        entry,
        attempt: claudeAttempt(entry),
        context: { ...context, expectedPackageSha256: 'f'.repeat(64) },
        outputDir: temporaryDirectory(),
      }),
    /digest differs from the authorized candidate/u,
  );

  const { prepareMemoryScenario } = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../../memory/scenario/memory-scenario-setup.mjs'
  );
  const previous = process.env.HARNESS_EXPECTED_PACKAGE_SHA256;
  process.env.HARNESS_EXPECTED_PACKAGE_SHA256 = 'f'.repeat(64);
  try {
    assert.throws(
      () =>
        prepareMemoryScenario(
          {
            repository: repositoryRoot,
            scenarioId: 'status-readonly',
            variant: 0,
            candidate: context.packageArtifact,
            outputRoot: temporaryDirectory(),
            model: context.model,
          },
          {
            id: 'codex',
            createProcessRuntime: () => ({ run: () => undefined, checked: () => undefined }),
          } as never,
        ),
      /digest differs from the authorized candidate/u,
    );
  } finally {
    if (previous === undefined) delete process.env.HARNESS_EXPECTED_PACKAGE_SHA256;
    else process.env.HARNESS_EXPECTED_PACKAGE_SHA256 = previous;
  }
});
