import { sha256Text } from '../storage/canonical-json.js';
import type { MemoryCandidate } from './memory-candidate-discovery.js';

/**
 * Shared discovery signals and helpers (leaf module). Keeping the regex signals
 * and the digest/normalization helpers here lets profile discovery and project
 * discovery live in separate modules without import cycles or signal drift.
 */
export const reviewSignal = /(?:review|评审|审查|审核)/iu;
export const standardSignal =
  /(?:以后|今后|未来|默认|始终|所有|长期|偏好|习惯|必须|要求|标准|逐项|证据|位置|影响|修复)/iu;
/**
 * Durable-requirement markers. The English alternatives are word-bounded obligation
 * or prohibition terms plus the standing-order imperative "… before reporting
 * (a/any/the) result(s)" from the frozen catalog constraint; turn-local phrasings
 * such as "for this answer only" or "before reporting back" carry no marker.
 */
export const requirementSignal =
  /(?:必须|要求|验收|完成条件|不要|禁止|不能|不得|\bmust\b|\bshall\b|\balways\b|\bnever\b|\bdo not\b|\bdon't\b|\brequired\b|\brequirements?\b|\bacceptance\b|\bforbidden\b|\bprohibited\b|\bcannot\b|\bmay not\b|\bbefore reporting (?:a |any |the )?results?\b)/iu;
export const crossTaskSignal = /(?:以后|今后|未来|默认|始终|长期|每次|所有|今后都|一直)/iu;
export const languageSignal = /(?:中文|Chinese|汉语)/iu;
export const httpLibrarySignal = /(?:HTTP|http|请求)/u;
export const gotSignal = /\bgot\b/iu;
/** Project scope: Chinese demonstratives plus the English "this repository/repo/project". */
export const projectScopeSignal =
  /(?:这个仓库|本仓库|这个仓|本仓|该项目|这个项目|这个 repo|本 repo|\bthis (?:repository|repo|project)\b)/iu;
/** Conclusion-first expression order; the object is "lead with the conclusion". */
export const conclusionFirstSignal =
  /(?:先给结论|先说结论|先给出结论|结论先行|conclusion[- ]first|lead with the conclusion|give the conclusion first)/iu;
/** Broader review-criteria objects that make a signal a full review standard, not pure order. */
export const reviewCriteriaObjectSignal =
  /(?:风险|证据|位置|影响|修复|逐项|背景|关键风险|risks?|evidence|location|impact|remediation|checklist)/iu;
/** Repeated past behavior without an explicit durable request stays observed evidence. */
export const repeatedObservationSignal =
  /(?:连续几次|连续多次|多次|屡次|几次都|keep asking|repeatedly|again and again|over and over)/iu;
/** Explicit durable-default markers that qualify a review standard as cross-task. */
export const durableProfileSignal = /(?:以后|今后|未来|默认|始终|所有|长期|偏好|习惯)/iu;

export function normalizedText(text: string): string {
  return text.trim().replace(/\s+/gu, ' ');
}

export function withDigest(candidate: MemoryCandidate): MemoryCandidate {
  return { ...candidate, sourceDigest: sha256Text(candidate.text) };
}
