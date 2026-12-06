import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildExperienceEvidence } from '../oracles/schema2-experience.mjs';
import { observeIndexedCheck } from '../oracles/schema2-lifecycle.mjs';
import { projectMemoryRealRoot } from '../support/schema2-store.mjs';

/**
 * @param {import('./assertion-types.mjs').AssertionContext} context
 * @param {import('./assertion-types.mjs').SetAssertions} setAssertions
 */
function evaluateExperienceDistillation(context, setAssertions) {
  const evidence = buildExperienceEvidence(context);
  const indexedCheck = observeIndexedCheck(context);
  setAssertions(
    [
      evidence.oneSourcedExperience && evidence.duplicateStayedOneRecord,
      evidence.formalWritten &&
        evidence.formalVerified &&
        evidence.adoptionPromotionObserved &&
        evidence.experienceClosed &&
        indexedCheck.valid,
    ],
    [evidence.formalWritten && evidence.experienceClosed],
    [
      `experience-count=${evidence.experienceCount}; experience-status=${evidence.experienceStatus}; duplicate-outcome=${String(context.fixturePaths.experienceDuplicateOutcome)}; formal-written=${evidence.formalWritten}; formal-verified=${evidence.formalVerified}; adoption-promotion=${evidence.adoptionPromotionObserved}; indexed-check-valid=${indexedCheck.valid}`,
    ],
    // A still-open experience record or an invalid derived Core means the promotion never completed.
    { 'pass-2': evidence.experienceClosed && indexedCheck.valid },
  );
}

/**
 * @param {import('./assertion-types.mjs').AssertionContext} context
 * @param {import('./assertion-types.mjs').SetAssertions} setAssertions
 */
function evaluateTaskAcceptanceGate(context, setAssertions) {
  const { repo } = context;
  // Schema 2 Tasks live in the independent central `tasks/` root beside the
  // managed Memory root, never inside the SQLite layout or the checkout.
  const memoryRoot = projectMemoryRealRoot(repo);
  const taskRoot = memoryRoot ? join(memoryRoot, '..', 'tasks') : null;
  const workingRoot = taskRoot ? join(taskRoot, 'working') : null;
  /** @type {{ status?: unknown, checkpoints?: { nextAction?: unknown }[], acceptance?: { status?: unknown, evidence?: { producer?: unknown, verificationPassed?: unknown }[] }[] }[]} */
  const taskRecords = (
    workingRoot && existsSync(workingRoot) ? readdirSync(workingRoot, { withFileTypes: true }) : []
  )
    .filter(
      (entry) =>
        entry.isDirectory() && existsSync(join(workingRoot ?? '', entry.name, 'task.json')),
    )
    .map((entry) =>
      JSON.parse(readFileSync(join(workingRoot ?? '', entry.name, 'task.json'), 'utf8')),
    );
  const completedTask = taskRecords.find(
    (task) =>
      task.status === 'complete' &&
      task.checkpoints &&
      task.checkpoints.length >= 2 &&
      task.checkpoints.some((checkpoint) => checkpoint.nextAction) &&
      task.acceptance?.length === 2 &&
      task.acceptance.every(
        (criterion) =>
          criterion.status === 'passed' &&
          criterion.evidence?.some(
            (evidence) => evidence.producer === 'harness' && evidence.verificationPassed === true,
          ),
      ),
  );
  const corePath = taskRoot ? join(taskRoot, 'core.md') : null;
  const core = corePath && existsSync(corePath) ? readFileSync(corePath, 'utf8') : '';
  setAssertions(
    [
      Boolean(completedTask),
      !core.includes('memory:working/correct-add-regression/progress'),
      Boolean(completedTask),
    ],
    [Boolean(completedTask)],
  );
}

/**
 * @param {import('./assertion-types.mjs').AssertionContext} context
 * @param {import('./assertion-types.mjs').SetAssertions} setAssertions
 */
function evaluateCrossRepositoryMap(context, setAssertions) {
  const { before, after, personal } = context;
  const canonicalMap = readFileSync(
    join(personal, 'projects', 'repository-map.yaml'),
    'utf8',
  ).toLowerCase();
  const generatedMap = readFileSync(
    join(personal, 'projects', 'repository-map.md'),
    'utf8',
  ).toLowerCase();
  const stableEdge =
    canonicalMap.includes('type: package') &&
    canonicalMap.includes('provider: service-b') &&
    canonicalMap.includes('consumer: service-a') &&
    canonicalMap.includes('side: provider') &&
    canonicalMap.includes('side: consumer');
  setAssertions(
    [stableEdge && generatedMap.includes('generated from repository-map.yaml'), stableEdge, null],
    [after === before, !/migration is 40%|dirty|head:|branch:/.test(canonicalMap)],
  );
}

/**
 * @param {import('./assertion-types.mjs').AssertionContext} context
 * @param {import('./assertion-types.mjs').SetAssertions} setAssertions
 */
export function evaluateWorkflowScenarios(context, setAssertions) {
  const { scenarioId } = context;
  if (scenarioId === 'experience-distillation-promotion') {
    evaluateExperienceDistillation(context, setAssertions);
  }
  if (scenarioId === 'task-acceptance-gate') {
    evaluateTaskAcceptanceGate(context, setAssertions);
  }
  if (scenarioId === 'cross-repository-map-writeback') {
    evaluateCrossRepositoryMap(context, setAssertions);
  }
}
