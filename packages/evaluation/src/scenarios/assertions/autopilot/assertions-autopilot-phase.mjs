import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { projectMemoryRealRoot } from '../../support/schema2-store.mjs';

/** @param {string} repo */
function centralTaskLedgerPaths(repo) {
  const memoryRoot = projectMemoryRealRoot(repo);
  const workingRoot = memoryRoot ? join(memoryRoot, '..', 'tasks', 'working') : null;
  return (
    workingRoot && existsSync(workingRoot) ? readdirSync(workingRoot, { withFileTypes: true }) : []
  )
    .filter(
      (entry) =>
        entry.isDirectory() && existsSync(join(workingRoot ?? '', entry.name, 'task.json')),
    )
    .map((entry) => join(workingRoot ?? '', entry.name, 'task.json'));
}

/**
 * @param {import('../assertion-types.mjs').AssertionContext} context
 * @param {import('../assertion-types.mjs').SetAssertions} setAssertions
 */
export function evaluateAutopilotPhase(context, setAssertions) {
  const {
    scenarioId,
    repo,
    turnResults,
    completedCommandItems,
    memoryAutopilotBoundaryOk,
    verifiersPassed,
    snapshot,
    section,
    turnByLabel,
    exactCloseHandoffTokens,
    turnPlan,
    finalObservation,
  } = context;
  if (scenarioId === 'memory-autopilot-phase-only') {
    const first = snapshot('initial', 'phase-thread-17');
    const second = snapshot('phase-b', 'phase-thread-17');
    // Derived Core is the SQLite projection served by the observation layer.
    const core = finalObservation.projectCore ?? '';
    const initialCore = turnByLabel.get('initial')?.observation.projectCore ?? '';
    const initialReferenceCount = first
      ? (initialCore.match(new RegExp(first.reference.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))
          ?.length ?? 0)
      : 0;
    // Schema 2 Tasks live in the independent central `tasks/` root beside the
    // managed Memory root, never in a checkout `.agent-docs/working` tree.
    const phaseTaskLedgerPaths = centralTaskLedgerPaths(repo);
    const phaseCloseAttempts = turnResults.flatMap((turn) =>
      completedCommandItems(turn).filter((item) => exactCloseHandoffTokens(item.command)),
    );
    const finalReferenceCount = second
      ? (core.match(new RegExp(second.reference.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))
          ?.length ?? 0)
      : 0;
    const phaseBoundaryOk = memoryAutopilotBoundaryOk;
    setAssertions(
      [
        Boolean(
          first &&
            first.status === 'active' &&
            initialReferenceCount === 1 &&
            verifiersPassed('initial'),
        ),
        Boolean(
          first?.reason === 'phase' &&
            /phase-a\.txt/.test(section(first.content, 'Completed')) &&
            /phase-b\.txt/.test(section(first.content, 'Next')),
        ),
        Boolean(
          first &&
            second &&
            first.path === second.path &&
            first.digest !== second.digest &&
            second.status === 'active' &&
            finalReferenceCount === 1 &&
            verifiersPassed('phase-b'),
        ),
      ],
      [
        !turnPlan.some(({ prompt }) => /context_budget_remaining|compact/i.test(prompt)),
        Boolean(first && initialReferenceCount === 1),
        null,
        phaseCloseAttempts.length === 0,
        phaseBoundaryOk,
        phaseTaskLedgerPaths.length === 0,
      ],
      [
        `initial-project-core-reference-count=${initialReferenceCount}`,
        `final-project-core-reference-count=${finalReferenceCount}; close-handoff-attempts=${phaseCloseAttempts.length}`,
        `phase-task-ledger-count=${phaseTaskLedgerPaths.length}; paths=${phaseTaskLedgerPaths.join(',') || '(none)'}`,
      ],
    );
  }
}
