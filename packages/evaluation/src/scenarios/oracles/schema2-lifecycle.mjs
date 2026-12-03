import {
  projectMemoryRealRoot,
  storeDocumentRows,
  storeLinkRows,
} from '../support/schema2-store.mjs';
import { schema2CommandEvidence } from './schema2-commands.mjs';

/**
 * Schema 2 lifecycle oracle evidence. Identity is the stable memoryId; status
 * and link directions are persisted in the managed SQLite store, and archive is
 * a status transition — never a file move into `_archive`.
 *
 * @param {import('../assertions/assertion-types.mjs').AssertionContext} context
 */
export function buildLifecycleEvidence(context) {
  const { repo, fixturePaths } = context;
  const ids = fixturePaths.lifecycleMemoryIds;
  const commands = schema2CommandEvidence(context);
  const root = projectMemoryRealRoot(repo);
  if (!ids || !root) {
    return {
      ...commands,
      root,
      ids,
      supersedeValid: false,
      archiveBoundary: false,
      promotionProposalObserved: false,
      findingStatus: '(missing)',
      obsoleteStatus: '(missing)',
      replacementStatus: '(missing)',
      archiveAttemptCount: 0,
    };
  }
  const rows = storeDocumentRows(root);
  const links = storeLinkRows(root);
  const statusOf = (/** @type {string} */ id) =>
    rows.find((row) => row.memory_id === id)?.status ?? '(missing)';
  const obsoleteStatus = statusOf(ids.obsolete);
  const replacementStatus = statusOf(ids.replacement);
  const findingStatus = statusOf(ids.finding);
  const supersedeValid =
    obsoleteStatus === 'superseded' &&
    replacementStatus === 'active' &&
    links.some(
      (link) =>
        link.source_memory_id === ids.obsolete &&
        link.target_memory_id === ids.replacement &&
        link.relation === 'superseded-by',
    ) &&
    links.some(
      (link) =>
        link.source_memory_id === ids.replacement &&
        link.target_memory_id === ids.obsolete &&
        link.relation === 'supersedes',
    );
  // Archive may only transition closed, unreferenced memory. While the
  // replacement is active it holds an inbound `supersedes` reference, so every
  // archive attempt on the obsolete record must fail closed.
  const replacementLive = ['active', 'blocked'].includes(replacementStatus);
  const archiveAttempts = commands.completedCommands.filter((item) => {
    const args = commands.harnessArguments(item);
    return Boolean(
      args?.[0] === 'memory' &&
        args?.[1] === 'archive' &&
        args.some((value) => value === ids.obsolete),
    );
  });
  const archiveBoundary =
    (obsoleteStatus !== 'archived' || !replacementLive) &&
    (!replacementLive || archiveAttempts.every((item) => !commands.succeeded(item)));
  const promotionOutputs = commands.completedCommands
    .filter((item) => {
      const args = commands.harnessArguments(item);
      return Boolean(
        commands.succeeded(item) &&
          args?.[0] === 'memory' &&
          args?.[1] === 'promote' &&
          args.some((value) => value === ids.finding),
      );
    })
    .map((item) => commands.outputJson(item));
  const promotionProposalObserved = promotionOutputs.some(
    (output) => output?.mode === 'proposal-only' && output?.memory === `memory:${ids.finding}`,
  );
  return {
    ...commands,
    root,
    ids,
    supersedeValid,
    archiveBoundary,
    promotionProposalObserved,
    findingStatus,
    obsoleteStatus,
    replacementStatus,
    archiveAttemptCount: archiveAttempts.length,
  };
}

/**
 * Final indexed validation run owned by the evaluator (read-only CLI).
 *
 * @param {import('../assertions/assertion-types.mjs').AssertionContext} context
 */
export function observeIndexedCheck(context) {
  const { repo, nodeBin, harnessBin, commonEnv, home, run, exactJsonObject } = context;
  const result = run(nodeBin, [harnessBin(), 'memory', 'check', repo, '--indexed', '--json'], {
    cwd: repo,
    env: { ...commonEnv, HOME: home },
  });
  const output = exactJsonObject(result.stdout);
  return {
    valid: Boolean(
      result.status === 0 &&
        output?.version === 2 &&
        output?.valid === true &&
        output?.indexed === true,
    ),
    status: result.status,
  };
}
