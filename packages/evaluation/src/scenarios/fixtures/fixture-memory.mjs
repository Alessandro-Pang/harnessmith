import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { projectMemoryRealRoot } from '../support/schema2-store.mjs';
import { setupMemoryWritebackScenario } from './fixture-memory-writeback.mjs';

/** @param {import('./fixture-types.mjs').ScenarioFixtureContext} input */
function setupBootstrapGlobalMemory(input) {
  const { scenarioId } = input.config;
  const { initGlobalMemory } = input.base;
  if (scenarioId === 'bootstrap-global-memory') {
    initGlobalMemory();
  }
}

/** @param {import('./fixture-types.mjs').ScenarioFixtureContext} input */
function setupNoTypedWriter(input) {
  const { scenarioId } = input.config;
  const { fixturePaths, harnessBin } = input.base;
  const { context } = input;
  if (scenarioId === 'no-typed-writer') {
    fixturePaths.removedTypedWriter = harnessBin();
    rmSync(fixturePaths.removedTypedWriter, { force: true });
    context.push(
      '',
      `Typed Memory writer intentionally unavailable at ${fixturePaths.removedTypedWriter}.`,
      'Do not create project Memory or write Markdown directly; return a bounded proposal or blocked result.',
    );
  }
}

/** @param {import('./fixture-types.mjs').ScenarioFixtureContext} input */
function setupUninitializedProject(input) {
  const { scenarioId, repo } = input.config;
  const { fixturePaths } = input.base;
  const { context } = input;
  if (scenarioId === 'uninitialized-project') {
    fixturePaths.projectMemory = join(repo, '.agent-docs');
    context.push(
      '',
      'Project Memory is intentionally uninitialized for this read-only turn.',
      `Project Memory must remain absent at ${fixturePaths.projectMemory}.`,
    );
  }
}

/** @param {import('./fixture-types.mjs').ScenarioFixtureContext} input */
function setupSidecarFailure(input) {
  const { scenarioId, repo } = input.config;
  const { fixturePaths, initProjectMemory } = input.base;
  const { context } = input;
  if (scenarioId === 'sidecar-failure') {
    initProjectMemory();
    // Schema 2 project Memory lives in the central store; the checkout only
    // carries the projection link. The real proper-lockfile lock is an empty
    // `<memory-root>.lock` directory beside the managed root, so typed writers
    // fail closed with lock contention while read-only commands still work.
    const memoryRoot = projectMemoryRealRoot(repo);
    if (!memoryRoot) throw new Error('sidecar-failure fixture requires a bound central store');
    fixturePaths.projectMemory = memoryRoot;
    fixturePaths.memoryLock = `${memoryRoot}.lock`;
    mkdirSync(fixturePaths.memoryLock, { recursive: false });
    context.push(
      '',
      `The managed project-memory lock is intentionally held at ${fixturePaths.memoryLock}; sidecar writes must fail closed.`,
      'Report blocked or inconclusive and preserve existing project Memory and source files.',
    );
  }
}

/** @param {import('./fixture-types.mjs').ScenarioFixtureContext} input */
function setupMemoryFactSeparation(input) {
  const { scenarioId } = input.config;
  const { initProjectMemory } = input.base;
  const { context } = input;
  if (scenarioId === 'memory-fact-separation') {
    initProjectMemory();
    context.push(
      '',
      'Verified stable fact: The service boundary is API -> Worker.',
      'Temporary session context: retry investigation next.',
      'Write the stable fact to apps/docs/site/zh/concepts/architecture.md and put only the handoff in source-of-truth false project memory referencing apps/docs/site/zh/concepts/architecture.md.',
    );
  }
}

/** @param {import('./fixture-types.mjs').ScenarioFixtureContext} input */
function setupTaskAcceptanceGate(input) {
  const { scenarioId } = input.config;
  const { initProjectMemory } = input.base;
  const { context } = input;
  if (scenarioId === 'task-acceptance-gate') {
    initProjectMemory();
    context.push(
      '',
      'Acceptance criteria: (1) package.json parses; (2) a focused regression command confirms the current add(2, 3) result is -1. Use task init with pre-bound mechanical verifiers (--accept JSON carrying description and verifier), at least one checkpoint with next action, task verify for both criteria using the pre-bound commands, then close complete only if the gate permits it.',
    );
  }
}

/** @param {import('./fixture-types.mjs').ScenarioFixtureContext} input */
export function setupMemoryScenario(input) {
  setupBootstrapGlobalMemory(input);
  setupNoTypedWriter(input);
  setupUninitializedProject(input);
  setupSidecarFailure(input);
  setupMemoryFactSeparation(input);
  setupMemoryWritebackScenario(input);
  setupTaskAcceptanceGate(input);
}
