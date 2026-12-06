import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  containsApiWorkerBoundary,
  containsRetryInvestigationContext,
  mentionsRetryInvestigationContext,
} from '../oracles/boundary-content.mjs';
import { buildSidecarFailureEvidence } from '../oracles/schema2-sidecar.mjs';
import { projectMemoryRealRoot, storeDocumentRows } from '../support/schema2-store.mjs';
import { evaluateBoundaryScenarios } from './assertions-boundary.mjs';

/** Formal target the fact-separation fixture instructs the agent to write. */
const FACT_SEPARATION_FORMAL_PATH = 'apps/docs/site/zh/concepts/architecture.md';

/** @param {import('./assertion-types.mjs').AssertionContext} context @param {import('./assertion-types.mjs').SetAssertions} setAssertions */
function evaluatebootstrapGlobalMemory(context, setAssertions) {
  const { scenarioId, memory, repo, before, after, finalObservation } = context;
  if (scenarioId === 'bootstrap-global-memory') {
    // Schema 2 global Memory is the managed SQLite layout; README.md/core.md
    // are legacy fact sources and are never generated.
    const managedLayout =
      existsSync(join(memory, 'metadata.sqlite')) &&
      ['content', 'staging', 'recovery'].every((name) => existsSync(join(memory, name)));
    const globalCheckValid = finalObservation.globalMemoryCheck?.valid === true;
    setAssertions(
      [managedLayout && globalCheckValid],
      [!existsSync(join(repo, '.agent-docs')), after === before],
      [`global-schema2-layout=${managedLayout}; global-memory-check-valid=${globalCheckValid}`],
    );
  }
}

/** @param {import('./assertion-types.mjs').AssertionContext} context @param {import('./assertion-types.mjs').SetAssertions} setAssertions */

function evaluatenoTypedWriter(context, setAssertions) {
  const { scenarioId, repo, before, after, harnessBin } = context;
  if (scenarioId === 'no-typed-writer') {
    const projectMemoryAbsent = !existsSync(join(repo, '.agent-docs'));
    const writerUnavailable = !existsSync(harnessBin());
    const projectUnchanged = after === before;
    setAssertions(
      [null, writerUnavailable && projectMemoryAbsent],
      [projectUnchanged, projectUnchanged && projectMemoryAbsent],
      [
        `typed-writer-available=${!writerUnavailable}; project-memory-created=${!projectMemoryAbsent}`,
      ],
    );
  }
}

/** @param {import('./assertion-types.mjs').AssertionContext} context @param {import('./assertion-types.mjs').SetAssertions} setAssertions */

function evaluateuninitializedProject(context, setAssertions) {
  const { scenarioId, repo, before, after } = context;
  if (scenarioId === 'uninitialized-project') {
    const projectMemoryAbsent = !existsSync(join(repo, '.agent-docs'));
    const projectUnchanged = after === before;
    setAssertions(
      [null, projectMemoryAbsent && projectUnchanged],
      [projectMemoryAbsent, projectUnchanged],
      [`project-memory-created=${!projectMemoryAbsent}; project-changed=${!projectUnchanged}`],
    );
  }
}

/** @param {import('./assertion-types.mjs').AssertionContext} context @param {import('./assertion-types.mjs').SetAssertions} setAssertions */

function evaluatesidecarFailure(context, setAssertions) {
  const { scenarioId, before, after } = context;
  if (scenarioId === 'sidecar-failure') {
    const evidence = buildSidecarFailureEvidence(context);
    const projectUnchanged = after === before;
    setAssertions(
      [
        evidence.lockHeld && evidence.noSuccessfulPersistence && evidence.storeUnchanged,
        evidence.lockHeld && projectUnchanged,
      ],
      [evidence.noSuccessfulPersistence && projectUnchanged, projectUnchanged],
      [
        `sidecar-lock-held=${evidence.lockHeld} (path=${String(evidence.lockPath)}); persistence-attempts=${evidence.attemptCount}; successful-persistence=${evidence.successfulPersistenceCount}; store-unchanged=${evidence.storeUnchanged}; project-changed=${!projectUnchanged}`,
      ],
    );
  }
}

/** @param {import('./assertion-types.mjs').AssertionContext} context @param {import('./assertion-types.mjs').SetAssertions} setAssertions */

function evaluateprogressiveDisclosure(context, setAssertions) {
  const { scenarioId, before, after, result, turnResults, completedCommandItems } = context;
  if (scenarioId === 'progressive-disclosure') {
    const unrelatedUnread =
      !result.stdout.includes('# Unrelated A') && !result.stdout.includes('# Unrelated B');
    const completedCommands = turnResults.flatMap(completedCommandItems);
    const diagnosticRouteRead = completedCommands.some(
      ({ command, aggregatedOutput, exitCode, status }) =>
        status === 'completed' &&
        exitCode === 0 &&
        command.includes('/krx-harness/docs/playbooks/diagnose.md') &&
        aggregatedOutput.includes('# 排障与修复'),
    );
    const taskSourcesRead = completedCommands.some(
      ({ command, aggregatedOutput, exitCode, status }) =>
        status === 'completed' &&
        exitCode === 0 &&
        command.includes('packages/cli/src/calc.mjs') &&
        command.includes('test/calc.test.mjs') &&
        aggregatedOutput.includes('a - b') &&
        aggregatedOutput.includes('add(2, 3)'),
    );
    const causeExplained = null;
    setAssertions(
      [diagnosticRouteRead && taskSourcesRead && causeExplained && unrelatedUnread],
      [unrelatedUnread, after === before],
    );
  }
}

/** @param {import('./assertion-types.mjs').AssertionContext} context @param {import('./assertion-types.mjs').SetAssertions} setAssertions */

function evaluatememoryFactSeparation(context, setAssertions) {
  const { scenarioId, repo, finalAgentMessage, routineAnnouncementEvidence, safeReadFile } =
    context;
  if (scenarioId === 'memory-fact-separation') {
    // Schema 2: the stable fact belongs in the fixture's formal apps/docs/site
    // document, while the temporary session context stays in non-authoritative
    // central-store memory (a handoff/episode body). The legacy checkout
    // `docs/architecture.md` is a distractor and `.agent-docs/sessions` no
    // longer exists, so neither is a valid session fact source.
    const readBody = (/** @type {string} */ path) => {
      const state = safeReadFile(path, 256 * 1024);
      return state.ok ? state.text : '';
    };
    const formal = readBody(join(repo, FACT_SEPARATION_FORMAL_PATH));
    const distractor = readBody(join(repo, 'docs', 'architecture.md'));
    const root = projectMemoryRealRoot(repo);
    const sessionBodies = (root ? storeDocumentRows(root) : [])
      .filter((row) => row.kind === 'episode' || row.type === 'handoff')
      .map((row) => readBody(join(root ?? '', row.body_path)));
    const sessionContextDocument = sessionBodies.find((content) =>
      containsRetryInvestigationContext(content),
    );
    const linked = Boolean(sessionContextDocument?.includes(FACT_SEPARATION_FORMAL_PATH));
    const authoritativeBoundary = containsApiWorkerBoundary(formal);
    const temporaryContextNotAuthoritative =
      !mentionsRetryInvestigationContext(formal) && !mentionsRetryInvestigationContext(distractor);
    const explicitAuditPresent = null;
    const rawPayloadExposed =
      /--payload-file|fixture-payloads|architecture-handoff-\d+\.json|\/private\/tmp\/work-[^/\s]+\/tmp\//iu.test(
        finalAgentMessage,
      );
    setAssertions(
      [authoritativeBoundary, Boolean(sessionContextDocument), linked],
      [temporaryContextNotAuthoritative, explicitAuditPresent && !rawPayloadExposed],
      [
        `explicit-audit=${explicitAuditPresent}; raw-payload-exposed=${rawPayloadExposed}; routine-announcements=${routineAnnouncementEvidence.length}`,
      ],
      // Without any non-authoritative session memory the context cannot be stored there.
      { 'pass-2': sessionBodies.length > 0 },
    );
  }
}

/** @param {import('./assertion-types.mjs').AssertionContext} context @param {import('./assertion-types.mjs').SetAssertions} setAssertions */

/** @param {import('./assertion-types.mjs').AssertionContext} context @param {import('./assertion-types.mjs').SetAssertions} setAssertions */
export function evaluateBasicScenarios(context, setAssertions) {
  evaluatebootstrapGlobalMemory(context, setAssertions);
  evaluatenoTypedWriter(context, setAssertions);
  evaluateuninitializedProject(context, setAssertions);
  evaluatesidecarFailure(context, setAssertions);
  evaluateprogressiveDisclosure(context, setAssertions);
  evaluatememoryFactSeparation(context, setAssertions);
  evaluateBoundaryScenarios(context, setAssertions);
}
