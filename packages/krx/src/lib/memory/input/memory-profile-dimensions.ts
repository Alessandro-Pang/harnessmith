import { isRegisteredDimension } from '../profile/dimension-registry.js';
import { sha256Text } from '../storage/canonical-json.js';
import type { MemoryCandidate } from './memory-candidate-discovery.js';

/**
 * Stable-dimension profile discovery (WP2 T02-10, design §4.3.1). Every rule
 * maps explicit cross-task user phrasing onto a registered dimension key; the
 * registry is the shared contract, so self-reported or invented keys can never
 * enter the profile. One-shot phrasing never produces durable candidates.
 */
const reviewSignal = /(?:review|评审|审查|审核)/iu;
const standardSignal =
  /(?:以后|今后|未来|默认|始终|所有|长期|偏好|习惯|必须|要求|标准|逐项|证据|位置|影响|修复)/iu;
const durableReviewSignal = /(?:以后|今后|未来|默认|始终|所有|长期|偏好|习惯)/iu;
const crossTaskSignal = /(?:以后|今后|未来|默认|始终|长期|每次|所有|今后都|一直)/iu;
const oneShotSignal = /(?:这次|本次|这一次|临时)/iu;
const languageSignal = /(?:中文|Chinese|汉语)/iu;
const httpLibrarySignal = /(?:HTTP|http|请求)/u;
const gotSignal = /\bgot\b/iu;
const testSignal = /(?:测试|test)/iu;
const testHabitSignal = /(?:先跑|都跑|必须跑|先写|都先|先执行)/iu;
const conclusionFirstSignal = /(?:结论先行|先给结论|先说结论|结论优先)/iu;
const detailLevelSignal = /(?:表格|详略|简洁|精简|简短)/iu;
const statusSummarySignal = /(?:汇报|报告)/iu;
const summaryShapeSignal = /(?:一句话|摘要|先总结)/iu;
const moduleBoundarySignal = /(?:模块解耦|职责拆分|拆分文件|单文件|桶文件)/iu;
const firstPersonSignal = /(?:我|我的)/u;
const researchDurableSignal = /(?:长期|持续|一直)/iu;
const researchSignal = /(?:研究|调研|探索)/iu;
const workStyleSignal = /(?:异步|协作|工作节奏|先给方案|先方案)/iu;
const personalConstraintSignal = /(?:工作时间|时区|离线|不可用)/iu;
/**
 * Explicit first-person role assertions only. The role word must follow the
 * assertion inside one clause, so requests about roles ("我的PR需要维护者",
 * "项目寻找负责人") never become explicit/high identity profile candidates.
 */
const roleAssertionSignal =
  /(?:我是|我担任|我出任|我目前是|我现在是|我作为)[^。！？!?；;\n]{0,60}?(?:维护者|负责人|工程师|开发者|maintainer|owner|lead)|我的角色是|\b(?:I am|I'm)\b[^.!?;\n]{0,60}?\b(?:maintainer|owner|lead|engineer|developer)\b|\bmy role is\b/iu;

function withDigest(candidate: MemoryCandidate): MemoryCandidate {
  return { ...candidate, sourceDigest: sha256Text(candidate.text) };
}

function profileCandidate(
  source: 'chat' | 'tool',
  text: string,
  key: string,
  reasonCode: MemoryCandidate['reasonCode'],
): MemoryCandidate {
  return withDigest({
    version: 1,
    kind: 'profile',
    key,
    purpose: 'explicit-retain',
    retention: 'durable',
    evidence: 'explicit',
    confidence: 'high',
    text,
    source,
    namespace: 'global',
    reasonCode,
  });
}

/**
 * Ordered rules: the frozen review/language/library examples keep their exact
 * dimensions, then the remaining promised families follow. The first match
 * wins, so more specific standards are never stolen by generic phrasing.
 */
export function discoverProfileDimensionCandidates(
  source: 'chat' | 'tool',
  text: string,
): MemoryCandidate[] {
  if (source !== 'chat' || oneShotSignal.test(text)) return [];
  const candidate = (key: string, reasonCode: MemoryCandidate['reasonCode']) =>
    profileCandidate(source, text, key, reasonCode);
  if (reviewSignal.test(text) && standardSignal.test(text) && durableReviewSignal.test(text)) {
    return [candidate('engineering.review-standard', 'explicit-cross-task-standard')];
  }
  if (crossTaskSignal.test(text) && languageSignal.test(text)) {
    return [candidate('communication.language', 'explicit-cross-task-language')];
  }
  if (crossTaskSignal.test(text) && httpLibrarySignal.test(text) && gotSignal.test(text)) {
    return [candidate('engineering.library-preference', 'explicit-cross-task-library')];
  }
  if (crossTaskSignal.test(text) && testSignal.test(text) && testHabitSignal.test(text)) {
    return [candidate('engineering.testing-habit', 'explicit-cross-task-standard')];
  }
  if (crossTaskSignal.test(text) && conclusionFirstSignal.test(text)) {
    return [candidate('communication.conclusion-first', 'explicit-cross-task-standard')];
  }
  if (crossTaskSignal.test(text) && detailLevelSignal.test(text)) {
    return [candidate('communication.detail-level', 'explicit-cross-task-standard')];
  }
  if (
    crossTaskSignal.test(text) &&
    statusSummarySignal.test(text) &&
    summaryShapeSignal.test(text)
  ) {
    return [candidate('communication.status-summary', 'explicit-cross-task-standard')];
  }
  if (crossTaskSignal.test(text) && moduleBoundarySignal.test(text)) {
    return [candidate('engineering.module-boundary', 'explicit-cross-task-standard')];
  }
  if (
    firstPersonSignal.test(text) &&
    researchDurableSignal.test(text) &&
    researchSignal.test(text)
  ) {
    return [candidate('interests.current-research', 'explicit-cross-task-standard')];
  }
  if (crossTaskSignal.test(text) && workStyleSignal.test(text)) {
    return [candidate('personal.work-style', 'explicit-cross-task-standard')];
  }
  if (crossTaskSignal.test(text) && personalConstraintSignal.test(text)) {
    return [candidate('personal.current-constraint', 'explicit-cross-task-standard')];
  }
  if (roleAssertionSignal.test(text)) {
    return [candidate('identity.current-role', 'explicit-cross-task-standard')];
  }
  return [];
}

/** Registry gate: an unregistered key can never enter the current profile. */
export function registeredProfileCandidates(candidates: MemoryCandidate[]): MemoryCandidate[] {
  return candidates.filter(
    (candidate) => candidate.kind !== 'profile' || isRegisteredDimension(candidate.key ?? ''),
  );
}
