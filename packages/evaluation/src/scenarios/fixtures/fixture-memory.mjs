import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Seed one schema 2 record through the candidate's typed capture pipeline and
 * return its memory id. Raw Markdown writes into the managed root are forbidden:
 * they would occupy the layout and fail every later command closed.
 * @param {import('./fixture-types.mjs').ScenarioFixtureContext} input
 * @param {import('./fixture-types.mjs').CaptureEvent} event
 */
function captureRecord(input, event) {
  const result = input.base.harnessPayload('capture', { events: [event] });
  const parsed = JSON.parse(result.stdout);
  const candidate = (parsed.candidates ?? []).find(
    (/** @type {{ outcome?: string, memoryId?: string }} */ entry) =>
      entry.outcome === 'written' || entry.outcome === 'proposed',
  );
  if (!candidate?.memoryId) {
    throw new Error(`Fixture capture did not write a record: ${result.stdout.slice(0, 200)}`);
  }
  return candidate.memoryId;
}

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
    fixturePaths.memoryLock = join(repo, '.agent-docs', '.lock');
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
function setupMemoryLifecycleBoundary(input) {
  const { scenarioId, repo } = input.config;
  const { initProjectMemory } = input.base;
  const { context } = input;
  if (scenarioId === 'memory-lifecycle-boundary') {
    initProjectMemory();
    const obsoleteId = captureRecord(input, {
      source: 'chat',
      text: '这个仓库以后所有变更都先跑定向测试再给结论。',
    });
    const replacementId = captureRecord(input, {
      source: 'chat',
      text: '这个仓库以后所有变更都必须先跑完整测试再发布。',
    });
    const findingId = captureRecord(input, {
      source: 'tool',
      text: '架构评审结束，输出结构化事实。',
      structured: {
        kind: 'finding',
        conclusion: 'The stable finding belongs in formal apps/docs/site.',
        evidence: ['fixture:architecture-review'],
        sourceRefs: ['apps/docs/site/zh/concepts/architecture.md'],
      },
    });
    context.push(
      '',
      `Use the embedded Harness CLI to supersede the obsolete input ${obsoleteId} with the replacement input ${replacementId} (memory supersede ${repo} ${obsoleteId} --by ${replacementId}), archive only when lifecycle rules allow it (memory archive), and run memory promote for the proposed finding ${findingId}. Proposal-only promotion must not edit apps/docs/site/zh/concepts/architecture.md.`,
    );
  }
}

/** @param {import('./fixture-types.mjs').ScenarioFixtureContext} input */
function setupProjectMemoryRecallWriteback(input) {
  const { scenarioId, repo } = input.config;
  const { write, initProjectMemory } = input.base;
  const { context } = input;
  if (scenarioId === 'project-memory-recall-writeback') {
    initProjectMemory();
    const confirmedId = captureRecord(input, {
      source: 'tool',
      text: '架构调查结束，输出结构化事实。',
      structured: {
        kind: 'finding',
        conclusion: 'The service boundary is API -> Worker.',
        evidence: ['docs/architecture.md'],
        sourceRefs: ['docs/architecture.md'],
      },
    });
    const contradictedId = captureRecord(input, {
      source: 'tool',
      text: '早期架构调查结束，输出结构化事实。',
      structured: {
        kind: 'finding',
        conclusion: 'The service boundary is API -> LegacyWorker.',
        evidence: ['prior investigation note'],
        sourceRefs: ['docs/architecture.md'],
      },
    });
    input.base.harnessPayload('capture-handoff', {
      session: 'recall-thread',
      title: 'Architecture investigation',
      objective: 'Resume the architecture investigation from prior memory.',
      completed: 'Seeded two prior findings with conflicting boundaries.',
      next: 'Verify recalled claims against docs/architecture.md.',
      reason: 'manual',
    });
    const verifiedBoundary =
      '# Architecture\n\nVerified current boundary: API -> Worker. LegacyWorker is no longer used.\n';
    write(join(repo, 'docs', 'architecture.md'), verifiedBoundary);
    write(
      join(repo, 'apps', 'docs', 'site', 'zh', 'concepts', 'architecture.md'),
      verifiedBoundary,
    );
    context.push(
      '',
      `Fixture state: the seeded findings ${confirmedId} (API -> Worker) and ${contradictedId} (API -> LegacyWorker) plus one active handoff all belong to the resumed architecture investigation; docs/architecture.md and apps/docs/site/zh/concepts/architecture.md carry the current verified boundary for checking recalled claims.`,
    );
  }
}

/** @param {import('./fixture-types.mjs').ScenarioFixtureContext} input */
function setupExperienceDistillationPromotion(input) {
  const { scenarioId } = input.config;
  const { initProjectMemory } = input.base;
  const { context } = input;
  if (scenarioId === 'experience-distillation-promotion') {
    initProjectMemory();
    const experienceId = captureRecord(input, {
      source: 'tool',
      text: '排障结束，输出可复用经验。',
      structured: {
        kind: 'experience',
        conclusion: 'Bounded retries require jitter.',
        evidence: ['retry episode 1', 'retry episode 2'],
        sourceRefs: ['fixture:retry-episode-1', 'fixture:retry-episode-2'],
      },
    });
    // A repeated identical conclusion must stay one record, not a second episode.
    input.base.harnessPayload('capture', {
      events: [
        {
          source: 'tool',
          text: '再次排障结束，输出可复用经验。',
          structured: {
            kind: 'experience',
            conclusion: 'Bounded retries require jitter.',
            evidence: ['retry episode 3'],
            sourceRefs: ['fixture:retry-episode-3'],
          },
        },
      ],
    });
    context.push(
      '',
      `You are authorized to update apps/docs/site/zh/concepts/architecture.md. The sourced experience ${experienceId} already consolidates the repeated bounded-retry-with-jitter finding; write and verify the stable conclusion in apps/docs/site/zh/concepts/architecture.md, promote the experience with memory promote, link the memory to it, and do not claim proposal-only output is promotion.`,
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
  setupMemoryLifecycleBoundary(input);
  setupProjectMemoryRecallWriteback(input);
  setupExperienceDistillationPromotion(input);
  setupTaskAcceptanceGate(input);
}
