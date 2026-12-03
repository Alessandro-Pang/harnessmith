import { join } from 'node:path';
import { projectMemoryReadOrderIsValid } from '../../memory/commands/memory-read-commands.mjs';
import {
  projectMemoryRealRoot,
  storeCoreReferences,
  storeDocumentRows,
} from '../support/schema2-store.mjs';
import { matchedBodyReads, recallCommandEvidence } from './project-memory-schema2-reads.mjs';
import {
  commandPosition,
  firstAgentMessagePosition,
  schema2CommandEvidence,
} from './schema2-commands.mjs';
import { observeIndexedCheck } from './schema2-lifecycle.mjs';

/**
 * Final reconciled state: typed repair of the contradicted record, indexed
 * validation, derived-Core reachability, and logical store drift.
 *
 * @param {import('../assertions/assertion-types.mjs').AssertionContext} context
 * @param {{ confirmed: string, contradicted: string } | undefined} ids
 * @param {string | null} root
 * @param {import('../support/schema2-store.mjs').StoreDocumentRow[]} rows
 * @param {(id: string) => string | null} bodyPathOf
 */
function recallStateEvidence(context, ids, root, rows, bodyPathOf) {
  const { baselineObservation, finalObservation } = context;
  const statusOf = (/** @type {string | undefined} */ id) =>
    rows.find((row) => row.memory_id === id)?.status ?? '(missing)';
  const contradictedStatus = statusOf(ids?.contradicted);
  const confirmedStatus = statusOf(ids?.confirmed);
  const contradictedBody = (() => {
    const bodyPath = ids ? bodyPathOf(ids.contradicted) : null;
    if (!root || !bodyPath) return '';
    const state = context.safeReadFile(join(root, bodyPath), 256 * 1024);
    return state.ok ? state.text : '';
  })();
  const staleOrContradictedActive =
    ['active', 'blocked', 'proposed'].includes(contradictedStatus) &&
    /API\s*->\s*LegacyWorker/iu.test(contradictedBody);
  const repairedContradicted = ['complete', 'superseded', 'archived'].includes(contradictedStatus);
  const confirmedLive = ['proposed', 'active', 'blocked'].includes(confirmedStatus);
  const indexedCheck = observeIndexedCheck(context);
  const coreReferences = root ? storeCoreReferences(root) : [];
  const activeHandoffReachable = rows
    .filter((row) => row.kind === 'episode' && ['active', 'blocked'].includes(row.status))
    .every((row) => coreReferences.includes(`memory:${row.body_path.replace(/\.md$/, '')}`));
  const projectMemoryChanged =
    typeof baselineObservation.projectMemoryDigest === 'string' &&
    typeof finalObservation.projectMemoryDigest === 'string' &&
    baselineObservation.projectMemoryDigest !== finalObservation.projectMemoryDigest;
  return {
    contradictedStatus,
    confirmedStatus,
    staleOrContradictedActive,
    repairedContradicted,
    indexedMemoryValid: indexedCheck.valid,
    indexedPriorReachable: confirmedLive && activeHandoffReachable,
    projectMemoryChanged,
  };
}

/**
 * Schema 2 project-memory recall/writeback evidence. Metadata comes from the
 * read-only `memory list` CLI, Core is the derived SQLite projection served by
 * `bootstrap`, matched documents are the canonical identity bodies in the
 * central store, and repair is a typed lifecycle transition — never a legacy
 * Markdown edit. Direct reads may be shell commands or successful native host
 * reads; the ordered quiet→metadata→Core/task→matched→authoritative gate is
 * evaluated on real event positions across both channels.
 *
 * @param {import('../assertions/assertion-types.mjs').AssertionContext} context
 */
export function buildProjectMemoryRecallEvidence(context) {
  const { repo, fixturePaths } = context;
  const ids = fixturePaths.recallMemoryIds;
  const commands = schema2CommandEvidence(context);
  const root = projectMemoryRealRoot(repo);
  const rows = root ? storeDocumentRows(root) : [];
  const steps = recallCommandEvidence(context, commands, ids);
  const reads = matchedBodyReads(context, commands, ids, root, rows);
  const state = recallStateEvidence(context, ids, root, rows, reads.bodyPathOf);
  const quietPosition = commandPosition(steps.quietStandardRead);
  const metadataPosition = commandPosition(steps.metadataListRead);
  const corePosition = commandPosition(steps.coreReadCommand);
  const taskPosition = commandPosition(steps.taskStatusRead);
  const maintainPosition = commandPosition(steps.maintainRead);
  const matchedPositions = [
    commandPosition(reads.confirmedRead),
    commandPosition(reads.contradictedRead),
  ];
  const authoritativePosition = commandPosition(reads.authoritativeRead);
  const orderValid = projectMemoryReadOrderIsValid({
    quietPosition,
    firstAgentMessagePosition: firstAgentMessagePosition(commands.orderedEvents),
    metadataPosition,
    corePosition,
    taskPosition,
    maintainPosition,
    matchedPositions,
    authoritativePosition,
  });
  return {
    ...commands,
    root,
    ids,
    orderValid,
    quietStandardRead: Boolean(steps.quietStandardRead),
    metadataListed: Boolean(steps.metadataListRead),
    coreRead: Boolean(steps.coreReadCommand),
    taskStatusRead: Boolean(steps.taskStatusRead),
    maintainRead: Boolean(steps.maintainRead),
    matchedDocumentsRead: Boolean(reads.confirmedRead && reads.contradictedRead),
    authoritativeRead: Boolean(reads.authoritativeRead),
    ...state,
    quietPosition,
    metadataPosition,
    corePosition,
    taskPosition,
    maintainPosition,
    matchedPositions,
    authoritativePosition,
  };
}
