import {
  crossTaskSignal,
  normalizedText,
  requirementSignal,
  withDigest,
} from './memory-discovery-signals.js';
import {
  discoverProfileDimensionCandidates,
  registeredProfileCandidates,
} from './memory-profile-dimensions.js';
import { discoverProfileCandidate } from './memory-profile-discovery.js';
import {
  type CandidateDetails,
  type StructuredCandidateFact,
  validateStructuredFact,
} from './memory-structured-fact.js';

export const candidateDiscoverySources = ['chat', 'tool'] as const;
type CandidateDiscoverySource = (typeof candidateDiscoverySources)[number];
type MemoryCandidateKind = 'input' | 'profile' | 'finding' | 'experience';
type MemoryCandidatePurpose = 'acceptance' | 'constraint' | 'explicit-retain';

export interface CandidateDiscoveryEvent {
  source: CandidateDiscoverySource;
  text: string;
  taskId?: string;
  structured?: StructuredCandidateFact;
  /**
   * Fail-closed pre-projection secret verdict. The capture input parser sets it
   * when the RAW event record — before the source/text/taskId/structured
   * projection drops extra keys such as `metadata.token` — carries
   * high-confidence secret material in any field. The secret gate honors it so
   * a secret hidden in a dropped field still blocks the whole run. It is an
   * audit flag only: never persisted, never echoed, and grants nothing. Clean
   * events omit it.
   */
  rawSecretDetected?: boolean;
}

export interface MemoryCandidate {
  version: 1;
  kind: MemoryCandidateKind;
  purpose: MemoryCandidatePurpose;
  retention: 'workstream' | 'durable';
  evidence: 'explicit' | 'observed';
  confidence: 'high' | 'medium';
  text: string;
  source: CandidateDiscoverySource;
  key?: string;
  workstream?: string;
  /** Containment target: global profile candidates vs project-only candidates. */
  namespace?: 'global' | 'project';
  /** Structured narrative payload; persisted bounded into body and memory_sources. */
  details?: CandidateDetails;
  /** Structured fact evidence; retained verbatim into the record body. */
  structuredEvidence?: string[];
  /** Structured fact real sources; retained into the record sourceRefs. */
  structuredSourceRefs?: string[];
  /** Stable digest of the normalized candidate text (audit, not authority). */
  sourceDigest?: string;
  reasonCode:
    | 'explicit-cross-task-standard'
    | 'task-acceptance-requirement'
    | 'explicit-cross-task-language'
    | 'explicit-cross-task-library'
    | 'explicit-cross-task-conclusion-first'
    | 'repeated-observation'
    | 'project-long-term-constraint'
    | 'structured-finding'
    | 'structured-experience';
}

/**
 * Project scope gate: Chinese demonstratives (这个/本/该/此/当前) across repository
 * nouns plus the English this/current forms. The broader upstream pattern keeps
 * every scoped phrasing project-contained before any global profile rule runs.
 */
const projectScopeSignal =
  /(?:(?:这个|本|该|此|当前)\s*(?:仓库|仓|项目|代码库|repo|repository)|(?:this|current)\s+(?:repo|repository|project|codebase))/iu;

/** Structured turn facts become sourced project proposals, never chat text. */
function discoverStructuredFact(event: CandidateDiscoveryEvent): MemoryCandidate[] {
  if (!event.structured) return [];
  const fact = event.structured;
  if (fact.kind !== 'finding' && fact.kind !== 'experience') return [];
  if (
    typeof fact.conclusion !== 'string' ||
    !Array.isArray(fact.evidence) ||
    !Array.isArray(fact.sourceRefs)
  ) {
    throw new Error(
      'Structured fact requires a string conclusion and string[] evidence/sourceRefs',
    );
  }
  if (!fact.conclusion.trim() || fact.evidence.length === 0 || fact.sourceRefs.length === 0) {
    return [];
  }
  validateStructuredFact(fact);
  const rationale = fact.rationale?.trim();
  const application = fact.application?.trim();
  return [
    withDigest({
      version: 1,
      kind: fact.kind,
      purpose: 'explicit-retain',
      retention: 'durable',
      evidence: 'observed',
      confidence: 'medium',
      text: normalizedText(fact.conclusion),
      source: event.source,
      namespace: 'project',
      details: {
        ...(rationale ? { rationale } : {}),
        ...(application ? { application } : {}),
        evidence: fact.evidence.map((item) => item.trim()),
        sourceRefs: fact.sourceRefs.map((ref) => ref.trim()),
      },
      structuredEvidence: [...fact.evidence],
      structuredSourceRefs: [...fact.sourceRefs],
      reasonCode: fact.kind === 'finding' ? 'structured-finding' : 'structured-experience',
    }),
  ];
}

/** Repository constraints and task acceptance requirements stay project inputs. */
function discoverProjectInput(event: CandidateDiscoveryEvent, text: string): MemoryCandidate[] {
  // A durable project-scoped constraint is a typed project input (active/blocked),
  // never a handoff and never the global profile. It is not limited to test rules.
  if (
    event.source === 'chat' &&
    projectScopeSignal.test(text) &&
    (crossTaskSignal.test(text) || requirementSignal.test(text))
  ) {
    return [
      withDigest({
        version: 1,
        kind: 'input',
        purpose: 'constraint',
        retention: 'durable',
        evidence: 'explicit',
        confidence: 'high',
        text,
        source: event.source,
        namespace: 'project',
        reasonCode: 'project-long-term-constraint',
      }),
    ];
  }
  if (event.taskId && event.source === 'chat' && requirementSignal.test(text)) {
    return [
      withDigest({
        version: 1,
        kind: 'input',
        purpose: 'acceptance',
        retention: 'workstream',
        evidence: 'explicit',
        confidence: 'high',
        text,
        source: event.source,
        workstream: event.taskId,
        namespace: 'project',
        reasonCode: 'task-acceptance-requirement',
      }),
    ];
  }
  return [];
}

/**
 * Stable-dimension candidate discovery (WP2 T02-10). Frozen examples:
 * `以后 HTTP 请求优先使用 got` → engineering.library-preference; `以后都用中文回答` →
 * communication.language; `以后评审先给结论` → communication.conclusion-first;
 * `以后代码评审默认先给结论，再列风险和证据` → engineering.review-standard;
 * `我连续几次都要求你先给结论` → observed/medium candidate only, never a write;
 * repository test constraint (Chinese or the English catalog original "For this
 * repository, run focused tests before reporting a result.") → project input;
 * `这次请用中文回答` / "For this answer only, be concise." → no durable
 * candidate; structured finding/experience facts → project proposals.
 *
 * Project containment gates profile discovery: a project-scoped preference can
 * never be promoted into the global profile by matching a global rule first.
 */
export function discoverMemoryCandidates(event: CandidateDiscoveryEvent): MemoryCandidate[] {
  const text = normalizedText(event.text);
  if (!text && !event.structured) return [];
  const structured = discoverStructuredFact(event);
  if (structured.length > 0) return structured;
  if (!projectScopeSignal.test(text)) {
    // Owner discrimination (conclusion-first vs review standard, repeated
    // observation) wins first; the remaining registered dimension families
    // follow. The registry gate keeps invented keys out of the profile.
    const owned = discoverProfileCandidate(event.source, text);
    const profile = registeredProfileCandidates(
      owned.length > 0 ? owned : discoverProfileDimensionCandidates(event.source, text),
    );
    if (profile.length > 0) return profile;
  }
  return discoverProjectInput(event, text);
}
