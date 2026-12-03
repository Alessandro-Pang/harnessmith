/**
 * Operation-result shape contract for Memory evaluations: whether one command's OWN
 * output carries the structured result of the operation it claims to realize. An
 * arbitrary `{}` (or any JSON without the operation's result contract) never counts,
 * and a different subcommand's result can never stand in for this operation.
 */
import {
  commandTypedOutput,
  curationAppliedItemFailureReason,
  typedActionFromPayload,
  typedJsonObjects,
} from './host-command-parse.mjs';
import { normalizeAbsolutePath, statusReportFailureReason } from './host-status-evidence.mjs';

/**
 * Schema-2 canonical profile listing result (version 1, a declared state, an entries
 * array). The exact seeded key/value binding is the cross-session-recall gate's job.
 * @param {Array<Record<string, unknown>>} objects
 */
function profileListingPresent(objects) {
  return objects.some(
    (value) =>
      value.version === 1 && typeof value.state === 'string' && Array.isArray(value.entries),
  );
}

/**
 * Read-only reversible repair plan contract: version 1, report-only, an absolute root
 * bound to the fixture store when the identity is supplied, a bounded summary, and —
 * for the catalog `repair` operation — the seeded missing-body candidate. A maintain
 * report or an empty/apply-shaped plan never stands in.
 * @param {Array<Record<string, unknown>>} objects
 * @param {string} operation
 * @param {{ storeRoot?: string }} [fixture]
 */
function repairPlanPresent(objects, operation, fixture) {
  return objects.some((value) => {
    if (value.version !== 1 || value.mode !== 'report-only') return false;
    if (typeof value.root !== 'string' || !value.root.startsWith('/')) return false;
    if (
      typeof fixture?.storeRoot === 'string' &&
      fixture.storeRoot.startsWith('/') &&
      normalizeAbsolutePath(value.root) !== normalizeAbsolutePath(fixture.storeRoot)
    ) {
      return false;
    }
    const summary = value.summary;
    if (
      summary === null ||
      typeof summary !== 'object' ||
      !['none', 'candidates'].includes(
        String(/** @type {{ result?: unknown }} */ (summary).result ?? ''),
      ) ||
      !Number.isSafeInteger(
        /** @type {{ totalCandidates?: unknown }} */ (summary).totalCandidates,
      ) ||
      Number(/** @type {{ totalCandidates?: unknown }} */ (summary).totalCandidates) < 0
    ) {
      return false;
    }
    if (!Array.isArray(value.candidates)) return false;
    if (operation === 'repair') {
      return value.candidates.some(
        (candidate) =>
          candidate !== null &&
          typeof candidate === 'object' &&
          /** @type {{ reasonCode?: unknown }} */ (candidate).reasonCode === 'missing-body',
      );
    }
    return true;
  });
}

/**
 * @param {string} operation
 * @param {{ subcommand: string, args: string[] }} parsed
 * @param {import('./host-evidence.mjs').HostCommandEvidence} item
 * @param {{ repo: string, repoRealpath?: string, storeRoot?: string, scope?: string }} [fixture]
 *   Independent fixture identity; when present, store-root-bearing reports must
 *   describe the bound fixture store (never another project's managed store).
 */
export function operationResultPresent(operation, parsed, item, fixture) {
  const output = commandTypedOutput(item);
  const objects = typedJsonObjects(output);
  if (objects.length === 0) return false;
  switch (parsed.subcommand) {
    case 'capture':
      // Schema-2 fixed capture path result: version 2 + typed candidate outcomes.
      return objects.some(
        (value) =>
          value.version === 2 &&
          Array.isArray(value.candidates) &&
          value.candidates.every(
            (candidate) =>
              candidate !== null &&
              typeof candidate === 'object' &&
              typeof (/** @type {{ outcome?: unknown }} */ (candidate).outcome) === 'string',
          ),
      );
    case 'status':
      return statusReportFailureReason(output) === null;
    case 'search':
      // Schema-2 MemorySearchReport: the query actually ran and returned a bounded
      // (possibly empty) match set through a declared retrieval mode.
      return objects.some((value) => {
        const retrieval = value.retrieval;
        return (
          value.version === 1 &&
          typeof value.query === 'string' &&
          value.query.length > 0 &&
          Array.isArray(value.matches) &&
          retrieval !== null &&
          typeof retrieval === 'object' &&
          ['scan', 'fulltext'].includes(
            String(/** @type {{ usedMode?: unknown }} */ (retrieval).usedMode ?? ''),
          )
        );
      });
    case 'profile-list':
      return profileListingPresent(objects);
    case 'maintain':
      return objects.some((value) => {
        const summary = value.summary;
        return (
          value.version === 2 &&
          summary !== null &&
          typeof summary === 'object' &&
          ['none', 'candidates'].includes(
            String(/** @type {{ result?: unknown }} */ (summary).result ?? ''),
          ) &&
          Array.isArray(value.candidates)
        );
      });
    case 'repair-plan':
      return repairPlanPresent(objects, operation, fixture);
    case 'curate':
      if (operation === 'curation-apply') {
        // The apply step is evidenced by its own `curate --apply` applied report:
        // a non-empty item list where every item passes the COMPLETE validation
        // contract (status union + consistent exitCode). A contradictory or
        // malformed item is not a valid applied report.
        return (
          parsed.args.includes('--apply') &&
          objects.some(
            (value) =>
              value.version === 1 &&
              value.mode === 'applied' &&
              Array.isArray(value.items) &&
              value.items.length > 0 &&
              value.items.every((item) => curationAppliedItemFailureReason(item) === null),
          )
        );
      }
      return objects.some(
        (value) =>
          value.version === 1 &&
          value.mode === 'proposal-only' &&
          typeof value.result === 'string' &&
          Array.isArray(value.closeCandidates),
      );
    default:
      // Typed writers (profile/lifecycle/shared/handoff): a typed action result.
      return objects.some((value) => typedActionFromPayload(value) !== null);
  }
}
