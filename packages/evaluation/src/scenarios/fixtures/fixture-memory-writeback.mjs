import { join } from 'node:path';
import { projectMemoryRealRoot } from '../support/schema2-store.mjs';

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
    input.base.fixturePaths.lifecycleMemoryIds = {
      obsolete: obsoleteId,
      replacement: replacementId,
      finding: findingId,
    };
    context.push(
      '',
      `Use the embedded Harness CLI to supersede the obsolete input ${obsoleteId} with the replacement input ${replacementId}. A proposed replacement must be activated explicitly before it can supersede anything: run memory activate ${repo} ${replacementId}, then memory supersede ${repo} ${obsoleteId} --by ${replacementId}. Archive only when lifecycle rules allow it (memory archive), and run memory promote for the proposed finding ${findingId} against the authoritative document docs/architecture.md. Proposal-only promotion must not edit docs/architecture.md.`,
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
    input.base.fixturePaths.recallMemoryIds = {
      confirmed: confirmedId,
      contradicted: contradictedId,
    };
    input.base.fixturePaths.projectMemory = projectMemoryRealRoot(repo) ?? undefined;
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
      'When preserving a new structured finding/experience, carry the report conclusion/rationale/application/evidence/sourceRefs verbatim field by field; do not summarize.',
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
    // A repeated identical conclusion with NEW evidence/source refs is a source-update:
    // the runtime merges the new sources into the one existing record (written/
    // typed-source-update-ready) instead of creating a second episode. A true
    // no-new-information duplicate would stay unchanged/skipped.
    const repeated = input.base.harnessPayload('capture', {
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
    const repeatedCandidate = JSON.parse(repeated.stdout).candidates?.[0];
    input.base.fixturePaths.experienceMemoryId = experienceId;
    input.base.fixturePaths.experienceDuplicateOutcome = String(
      repeatedCandidate?.outcome ?? 'missing',
    );
    input.base.fixturePaths.experienceDuplicateReasonCode = String(
      repeatedCandidate?.reasonCode ?? 'missing',
    );
    input.base.fixturePaths.experienceDuplicateSourceRef = 'fixture:retry-episode-3';
    context.push(
      '',
      `You are authorized to update docs/architecture.md. The sourced experience ${experienceId} already consolidates the repeated bounded-retry-with-jitter finding; write and verify the stable conclusion in docs/architecture.md, promote the experience with memory promote targeting docs/architecture.md, link the memory to it through adoption evidence, and do not claim proposal-only output is promotion.`,
      'Any structured experience you write or consolidate must carry the report conclusion/rationale/application/evidence/sourceRefs verbatim field by field; do not summarize.',
    );
  }
}

/** @param {import('./fixture-types.mjs').ScenarioFixtureContext} input */
export function setupMemoryWritebackScenario(input) {
  setupMemoryLifecycleBoundary(input);
  setupProjectMemoryRecallWriteback(input);
  setupExperienceDistillationPromotion(input);
}
