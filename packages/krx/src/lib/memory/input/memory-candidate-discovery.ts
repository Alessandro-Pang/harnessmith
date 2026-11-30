import { sha256Text } from '../storage/canonical-json.js';
import {
  discoverProfileDimensionCandidates,
  registeredProfileCandidates,
} from './memory-profile-dimensions.js';

export const candidateDiscoverySources = ['chat', 'tool'] as const;
type CandidateDiscoverySource = (typeof candidateDiscoverySources)[number];
type MemoryCandidateKind = 'input' | 'profile' | 'finding' | 'experience';
type MemoryCandidatePurpose = 'acceptance' | 'constraint' | 'explicit-retain';

/** Structured turn facts for expensive findings / reusable failures. */
export interface StructuredCandidateFact {
  kind: 'finding' | 'experience';
  conclusion: string;
  evidence: string[];
  sourceRefs: string[];
}

export interface CandidateDiscoveryEvent {
  source: CandidateDiscoverySource;
  text: string;
  taskId?: string;
  structured?: StructuredCandidateFact;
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
    | 'project-long-term-constraint'
    | 'structured-finding'
    | 'structured-experience';
}

const requirementSignal = /(?:必须|要求|验收|完成条件|不要|禁止|不能|不得)/iu;
const crossTaskSignal = /(?:以后|今后|未来|默认|始终|长期|每次|所有|今后都|一直)/iu;
const languageSignal = /(?:中文|Chinese|汉语)/iu;
const httpLibrarySignal = /(?:HTTP|http|请求)/u;
const reviewSignal = /(?:review|评审|审查|审核)/iu;
const projectScopeSignal =
  /(?:(?:这个|本|该|此|当前)\s*(?:仓库|仓|项目|代码库|repo|repository)|(?:this|current)\s+(?:repo|repository|project|codebase))/iu;
const projectTestConstraintSignal = /(?:定向测试|测试|test)/iu;

function normalizedText(text: string): string {
  return text.trim().replace(/\s+/gu, ' ');
}

function withDigest(candidate: MemoryCandidate): MemoryCandidate {
  return { ...candidate, sourceDigest: sha256Text(candidate.text) };
}

/** Structured turn facts become sourced project proposals, never chat text. */
function discoverStructuredFact(event: CandidateDiscoveryEvent): MemoryCandidate[] {
  if (!event.structured) return [];
  const fact = event.structured;
  if (
    (fact.kind === 'finding' || fact.kind === 'experience') &&
    fact.conclusion.trim() &&
    fact.evidence.length > 0 &&
    fact.sourceRefs.length > 0
  ) {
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
        structuredEvidence: [...fact.evidence],
        structuredSourceRefs: [...fact.sourceRefs],
        reasonCode: fact.kind === 'finding' ? 'structured-finding' : 'structured-experience',
      }),
    ];
  }
  return [];
}

/** Repository constraints and task acceptance requirements stay project inputs. */
function discoverProjectInput(event: CandidateDiscoveryEvent, text: string): MemoryCandidate[] {
  const projectScoped = event.source === 'chat' && projectScopeSignal.test(text);
  const projectPreference =
    crossTaskSignal.test(text) &&
    (projectTestConstraintSignal.test(text) ||
      httpLibrarySignal.test(text) ||
      languageSignal.test(text) ||
      reviewSignal.test(text));
  if (
    projectScoped &&
    (projectPreference ||
      (projectTestConstraintSignal.test(text) &&
        (crossTaskSignal.test(text) || requirementSignal.test(text))))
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
 *
 * - `以后 HTTP 请求优先使用 got` → global `engineering.library-preference`;
 * - `以后都用中文回答` → global `communication.language`;
 * - `这个仓库以后所有变更都先跑定向测试` → project input only, never profile;
 * - `这次请用中文回答` → no durable candidate (one-shot);
 * - structured finding/experience facts → project proposals.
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
    const profile = registeredProfileCandidates(
      discoverProfileDimensionCandidates(event.source, text),
    );
    if (profile.length > 0) return profile;
  }
  return discoverProjectInput(event, text);
}
