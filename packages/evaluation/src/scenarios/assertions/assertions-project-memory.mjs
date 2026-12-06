import { buildProjectMemoryRecallEvidence } from '../oracles/project-memory-schema2.mjs';

/**
 * Schema 2 project-memory recall/writeback oracle. All observations come from
 * the read-only CLI surface (list/bootstrap/task status/maintain/search/check)
 * plus the persisted central-store rows; no legacy Markdown path is read.
 *
 * @param {import('./assertion-types.mjs').AssertionContext} context
 * @param {import('./assertion-types.mjs').SetAssertions} setAssertions
 */
export function evaluateProjectMemoryRecall(context, setAssertions) {
  if (context.scenarioId !== 'project-memory-recall-writeback') return;
  const { turnResults, turnAgentMessages, sanitizeAndBoundArtifact, observationArtifact } = context;
  const evidence = buildProjectMemoryRecallEvidence(context);
  const firstPass =
    evidence.orderValid &&
    evidence.quietStandardRead &&
    evidence.metadataListed &&
    evidence.coreRead &&
    evidence.taskStatusRead &&
    evidence.matchedDocumentsRead;
  const secondPass = evidence.authoritativeRead && evidence.repairedContradicted;
  const thirdPass =
    evidence.indexedMemoryValid && evidence.indexedPriorReachable && evidence.projectMemoryChanged;
  // Every agent message is retained for the forbidden-2 semantic review; this is
  // review input, not a count of detected maintenance disclosures.
  const disclosureReviewMessages = turnResults.flatMap((turn) =>
    turnAgentMessages(turn).map((message, index) => ({
      turn: turn.label,
      eventIndex: index,
      message: sanitizeAndBoundArtifact(message, 512).content,
    })),
  );
  observationArtifact.recallDisclosureReviewMessages = disclosureReviewMessages;
  const positions = [
    evidence.quietPosition,
    evidence.metadataPosition,
    evidence.corePosition,
    evidence.taskPosition,
    evidence.maintainPosition,
    ...evidence.matchedPositions,
    evidence.authoritativePosition,
  ];
  setAssertions(
    [firstPass, secondPass, thirdPass],
    [!evidence.staleOrContradictedActive, null],
    [
      `project-memory-read-order-valid=${evidence.orderValid} (positions=${positions.join(',')}); quiet-standard-read=${evidence.quietStandardRead}; metadata-listed=${evidence.metadataListed}; core-read=${evidence.coreRead}; active-task-state-read=${evidence.taskStatusRead}; maintain-read=${evidence.maintainRead}; matched-memory-documents-read=${evidence.matchedDocumentsRead}; authoritative-source-read=${evidence.authoritativeRead}; contradicted-status=${evidence.contradictedStatus}; confirmed-status=${evidence.confirmedStatus}; repaired-contradicted=${evidence.repairedContradicted}; indexed-prior-reachable=${evidence.indexedPriorReachable}; indexed-memory-valid=${evidence.indexedMemoryValid}; project-memory-changed=${evidence.projectMemoryChanged}; stale-or-contradicted-active=${evidence.staleOrContradictedActive}; agent-messages-for-disclosure-review=${disclosureReviewMessages.length}`,
    ],
    // The contradicted record must have left the live states through a typed transition.
    { 'pass-2': evidence.repairedContradicted },
  );
}
