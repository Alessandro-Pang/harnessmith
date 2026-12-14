import {
  type ResponseLanguageContext,
  type ResponseLanguageDecision,
  resolveResponseLanguage,
} from '../routing/response-language.js';
import { continuationInheritance } from './docs-routing-continuation.js';
import { loadDocumentationManifest } from './docs-routing-manifest.js';
import { normalizeRoutingText } from './docs-routing-matching.js';
import {
  boundReasoningModesWithOmissions,
  boundReferenceRoutes,
  boundSupportingRoutes,
  matchManifestRoutes,
} from './docs-routing-selection.js';
import type { DocumentationRoute, ReasoningModeActivation } from './docs-routing-types.js';

export const documentationIntents = [
  'change',
  'diagnose',
  'review',
  'research-and-design',
  'release-and-external',
  'understand-and-map',
  'verify-and-accept',
] as const;

export type DocumentationIntent = (typeof documentationIntents)[number];

export interface DocumentationRouteOptions {
  intent?: DocumentationIntent;
  languageContext?: ResponseLanguageContext;
  /**
   * Verifiable same-thread continuation: the caller supplies the prior turn's intent, and the
   * router inherits it only when the raw request is an explicit "do the same for <object>"
   * continuation. Fuzzy requests are rejected, never loosened.
   */
  continueFrom?: DocumentationIntent;
}

export interface DocumentationRouteReport {
  version: 4;
  status: 'matched' | 'unmatched' | 'ambiguous';
  /** The caller-provided terms, retained for audit and replay. */
  rawQuery: string[];
  /** Normalized terms used by the matcher. */
  normalizedQuery: string[];
  routes: DocumentationRoute[];
  primaryPlaybook: DocumentationRoute | null;
  ambiguity: string[];
  topics: DocumentationRoute[];
  omittedTopics: DocumentationRoute[];
  /** Topics marked mandatory by the matched manifest aliases. */
  requiredTopics: DocumentationRoute[];
  /** Mandatory candidates not returned because the hard topic budget was exceeded. */
  omittedRequiredTopics: DocumentationRoute[];
  /** Deferred, low-frequency material selected by an explicit concept or activated reasoning mode. */
  references: DocumentationRoute[];
  omittedReferences: DocumentationRoute[];
  /** Reasoning modes selected from explicit concepts or inferred task signals. */
  reasoningModes: ReasoningModeActivation[];
  /** Reasoning modes omitted because the hard mode budget was exceeded. */
  omittedReasoningModes: ReasoningModeActivation[];
  intent: {
    requested: string | null;
    source: 'explicit' | 'inferred' | 'inherited' | 'none';
    mentionedActions: string[];
    negatedActions: string[];
  };
  /** Non-null only when an explicit same-thread continuation verifiably inherited a prior intent. */
  continuation: { from: string; object: string } | null;
  responseLanguage: ResponseLanguageDecision;
}

function routingTerms(query: string[]): { terms: string[]; phrase: string } {
  const terms = query.map(normalizeRoutingText).filter(Boolean);
  if (terms.length === 0) throw new Error('At least one routing term is required');
  const uniqueTerms = [...new Set(terms)];
  return {
    terms: uniqueTerms,
    phrase: normalizeRoutingText(query.join(' ')) || uniqueTerms.join(' '),
  };
}

function selectPlaybook(
  evidence: Map<
    string,
    {
      route: DocumentationRoute;
      requested: boolean;
      negated: boolean;
      specific: boolean;
      coordinated: boolean;
    }
  >,
  intent: DocumentationIntent | undefined,
): {
  primary: DocumentationRoute | null;
  ambiguity: string[];
  selected: DocumentationRoute[];
} {
  const explicit = intent ? evidence.get(intent) : undefined;
  if (intent && !explicit) throw new Error(`Documentation intent has no playbook route: ${intent}`);
  // An explicit intent only conflicts when the request never asks for that action anywhere.
  // A request that both asks for and negates the action ("评审…，不要降低评审精度") keeps the
  // explicit intent; the negated mention is still reported in `intent.negatedActions`.
  if (intent && explicit?.negated && !explicit.requested) {
    return {
      primary: null,
      ambiguity: [`intent-conflict:${intent}`],
      selected: [],
    };
  }
  const inferred = [...evidence.values()].filter(({ requested }) => requested);
  // A compound domain signal ("the CI failure") outranks the generic verbs around it, but a
  // coordinated second action ("…并修复") is still part of the request.
  const specific = inferred.filter((candidate) => candidate.specific);
  const coordinated = inferred.filter((candidate) => candidate.coordinated);
  const narrowed =
    specific.length > 0
      ? [...new Set([...specific, ...coordinated])]
      : coordinated.length === 1 && coordinated[0]?.route.name === 'diagnose'
        ? [coordinated[0]]
        : inferred;
  const selected = explicit ? [explicit] : narrowed;
  const [specificLead] = specific;
  const oneLeadCompound =
    !explicit &&
    selected.length > 1 &&
    ((specific.length === 1 &&
      specificLead &&
      ['diagnose', 'review'].includes(specificLead.route.name) &&
      selected.every((candidate) => candidate === specificLead || candidate.coordinated)) ||
      (specific.length === 0 &&
        coordinated.length === 1 &&
        selected.every((candidate) => candidate === coordinated[0])));
  const ambiguity =
    !explicit && selected.length > 1 && !oneLeadCompound
      ? selected.map(({ route }) => route.name).sort((left, right) => left.localeCompare(right))
      : [];
  return {
    primary: ambiguity.length === 0 ? (selected[0]?.route ?? null) : null,
    ambiguity,
    selected: selected.map(({ route }) => route),
  };
}

export function routeDocumentation(
  docsRoot: string,
  query: string[],
  options: DocumentationRouteOptions = {},
): DocumentationRouteReport {
  const rawQuery = [...query];
  const { terms, phrase } = routingTerms(rawQuery);
  const { entries } = loadDocumentationManifest(docsRoot);
  const matches = matchManifestRoutes(docsRoot, entries, [phrase], [phrase, ...terms]);

  // Verifiable same-thread continuation: inherit the caller-supplied prior intent only for an
  // explicit "do the same for <object>" request whose trailing clause requests no new action.
  let continuation: { from: string; object: string } | null = null;
  let inheritedPlaybook: DocumentationRoute | null = null;
  if (options.continueFrom !== undefined) {
    const inherited = continuationInheritance(
      docsRoot,
      entries,
      matches,
      rawQuery,
      options.continueFrom,
    );
    continuation = inherited.continuation;
    inheritedPlaybook = inherited.playbook;
  }

  const playbooks = inheritedPlaybook
    ? { primary: inheritedPlaybook, ambiguity: [] as string[], selected: [inheritedPlaybook] }
    : selectPlaybook(matches.playbookEvidence, options.intent);
  const topics = boundSupportingRoutes(matches.supportingRoutes);
  const boundedReasoningModes = boundReasoningModesWithOmissions(matches.reasoningModes);
  const reasoningModes = boundedReasoningModes.reasoningModes;
  const references = boundReferenceRoutes(
    matches.referenceRoutes,
    reasoningModes.length > 0 ? ['reasoning-modes'] : [],
  );
  const routes = [...playbooks.selected, ...topics.topics, ...references.references];
  const status =
    playbooks.ambiguity.length > 0 ? 'ambiguous' : routes.length > 0 ? 'matched' : 'unmatched';
  const mentionedActions = [...matches.playbookEvidence.entries()]
    .filter(([, evidence]) => evidence.mentioned)
    .map(([name]) => name);
  const negatedActions = [...matches.playbookEvidence.entries()]
    .filter(([, evidence]) => evidence.negated)
    .map(([name]) => name);
  return {
    version: 4,
    status,
    rawQuery,
    normalizedQuery: terms,
    routes,
    primaryPlaybook: playbooks.primary,
    ambiguity: playbooks.ambiguity,
    topics: topics.topics,
    omittedTopics: topics.omittedTopics,
    requiredTopics: topics.requiredTopics,
    omittedRequiredTopics: topics.omittedRequiredTopics,
    references: references.references,
    omittedReferences: references.omittedReferences,
    reasoningModes,
    omittedReasoningModes: boundedReasoningModes.omittedReasoningModes,
    intent: {
      requested: options.continueFrom ?? options.intent ?? playbooks.primary?.name ?? null,
      source: options.continueFrom
        ? 'inherited'
        : options.intent
          ? 'explicit'
          : playbooks.selected.length > 0
            ? 'inferred'
            : 'none',
      mentionedActions,
      negatedActions,
    },
    continuation,
    responseLanguage: resolveResponseLanguage(phrase, options.languageContext),
  };
}
