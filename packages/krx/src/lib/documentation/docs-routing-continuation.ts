import { continuationRequestEvidence, normalizeRoutingText } from './docs-routing-matching.js';
import { type ManifestRouteMatches, matchManifestRoutes } from './docs-routing-selection.js';
import type { DocumentationManifestEntry, DocumentationRoute } from './docs-routing-types.js';

/**
 * Gate the caller-supplied prior intent on a bounded, explicit continuation pattern. Fuzzy or
 * compound requests are rejected so inheritance never loosens the unmatched-and-ask contract.
 * The prior intent is supplied by the caller (verifiable inheritance), never guessed.
 */
export function continuationInheritance(
  docsRoot: string,
  entries: Record<string, DocumentationManifestEntry>,
  matches: ManifestRouteMatches,
  rawQuery: string[],
  continueFrom: string,
): { continuation: { from: string; object: string }; playbook: DocumentationRoute } {
  const fromEvidence = matches.playbookEvidence.get(continueFrom);
  if (!fromEvidence) {
    throw new Error(`Continuation intent has no playbook route: ${continueFrom}`);
  }
  const evidence = continuationRequestEvidence(rawQuery.join(' '));
  if (!evidence.continuation || !evidence.object) {
    throw new Error(
      'continue-from requires an explicit same-thread continuation request ("do the same for <object>"); fuzzy requests are not inherited',
    );
  }
  if (evidence.remainder) {
    const remainderMatches = matchManifestRoutes(
      docsRoot,
      entries,
      [normalizeRoutingText(evidence.remainder)],
      [],
    );
    const requestsNewAction = [...remainderMatches.playbookEvidence.values()].some(
      (candidate) => candidate.requested,
    );
    if (requestsNewAction) {
      throw new Error('Continuation trailing clause requests a new action; route it explicitly');
    }
  }
  return {
    continuation: { from: continueFrom, object: evidence.object },
    playbook: fromEvidence.route,
  };
}
