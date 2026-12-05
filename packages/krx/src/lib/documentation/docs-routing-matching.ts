import {
  routingMatchIsControlDirective,
  routingMatchIsIllustrative,
  routingMatchIsNegated,
  routingMatchIsQuoted,
  routingQuoteIsPrescribed,
} from './docs-routing-mention-context.js';

export interface PlaybookAliasEvidence {
  mentioned: boolean;
  negated: boolean;
  requested: boolean;
  /** A request carried by a compound domain alias rather than a generic verb. */
  specific: boolean;
  /** A second action after and/then/并, which must survive specificity filtering. */
  coordinated: boolean;
}

/** Explaining is a byproduct of any other action, so it never adds a second coordinated request. */
const explanatoryAliases = new Set(['explain', '讲解', '说明']);

export function normalizeRoutingText(value: string): string {
  return value
    .normalize('NFKC')
    .trim()
    .toLocaleLowerCase('und')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ');
}

function escapeRegularExpression(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function routingMatchPositions(candidate: string, term: string): number[] {
  if (/\p{Script=Han}/u.test(candidate)) {
    const positions: number[] = [];
    let offset = 0;
    while (offset <= term.length - candidate.length) {
      const position = term.indexOf(candidate, offset);
      if (position === -1) break;
      positions.push(position);
      offset = position + candidate.length;
    }
    return positions;
  }
  const pattern = new RegExp(
    `(?:^|[^\\p{L}\\p{N}])(${escapeRegularExpression(candidate)})(?=$|[^\\p{L}\\p{N}])`,
    'gu',
  );
  return [...term.matchAll(pattern)].map(
    (match) => (match.index ?? 0) + match[0].length - (match[1]?.length ?? 0),
  );
}

function routingMatchIsRequestedAction(candidate: string, term: string, position: number): boolean {
  const clause =
    term
      .slice(0, position)
      .split(/[,.!?;，。！？；]/u)
      .at(-1) ?? '';
  const prefix = clause.trim();
  if (prefix === '') return true;
  if (
    /^(?:please|can you|could you|would you|i want you to|i need you to|i(?:'d)?\s+(?:want|need|would like)\s+to|we\s+(?:need|want)\s+to|please\s+help\s+me|(?:can|could|would) you please|please\s+run(?:\s+the)?|run the|let(?:'s| us)|now|then|also|attempt(?:\s+to)?|(?:please\s+)?(?:keep going|continue)(?:\s+until(?:\s+\p{L}+){0,6})?|until(?:\s+\p{L}+){0,6})$/u.test(
      prefix,
    )
  ) {
    return true;
  }
  if (routingMatchIsCoordinated(candidate, prefix)) return true;
  return /^(?:(?:(?:请你?|请帮忙|请协助|帮我|给我|我想(?:要)?|我需要|我希望|希望你?|现在|继续|重新|开始|进行|执行|来|需要|要求|想要|逐个|并|只)\s*)+(?:[把将给][\p{Script=Han}\p{L}\p{N} ._-]{0,24})?|(?:结合|基于|根据)[\p{L}\p{N} ._-]{0,40}(?:来)?|(?:直到|直至)[\p{Script=Han}\p{L}\p{N} ._-]{0,16})$/u.test(
    prefix,
  );
}

/**
 * Compound aliases name a domain rather than reuse a common verb, so they can
 * outrank a generic verb in the same clause. High-loss aliases such as
 * remote-write stay mention-only unless they sit in a request position.
 */
function routingMatchIsCoordinated(candidate: string, prefix: string): boolean {
  if (explanatoryAliases.has(candidate)) return false;
  if (/(?:^|[^\p{L}\p{N}])(?:and(?:\s+then)?|then|plus|also)$/u.test(prefix)) return true;
  return /(?:并且?|然后|接着|再|顺便)$/u.test(prefix);
}

function routingAliasIsSpecific(candidate: string): boolean {
  if (candidate.includes(' ')) return true;
  if (/\p{Script=Han}/u.test(candidate) && [...candidate].length >= 3) return true;
  return /exception|leak|crash|failure|failed|failing/u.test(candidate);
}

function routingAliasIsSymptomCompound(candidate: string): boolean {
  return /失败|故障|缺陷|事故|报错|异常|泄漏|崩溃|fail|incident|exception|leak|crash/u.test(
    candidate,
  );
}

function routingVerifyIsAssumption(candidate: string, after: string): boolean {
  if (!/^(?:verify|validate|prove|验证|验收|核验|证明|复核)$/u.test(candidate)) return false;
  return /^(?:my\s+)?(?:assumptions?|hypothes[ei]s|前提|假设)\b/u.test(after);
}

function routingReviewIsDesignComparison(candidate: string, after: string): boolean {
  if (!/^(?:assess|评估)$/u.test(candidate)) return false;
  return /^(?:[0-9一二两三四五六七八九十]+)?(?:方案|候选|选项|alternatives?|candidates?|options?)/u.test(
    after,
  );
}

function routingResearchIsRequestedByComparisonVerb(candidate: string, prefix: string): boolean {
  if (
    !/^(?:方案|候选|选项|alternative|alternatives|candidate|candidates|option|options)$/u.test(
      candidate,
    )
  ) {
    return false;
  }
  return /(?:评估|assess|compare|对比)[0-9一二两三四五六七八九十]*\s*$/u.test(prefix);
}

function routingMatchIsNominalReference(
  candidate: string,
  term: string,
  position: number,
): boolean {
  const before =
    term
      .slice(0, position)
      .split(/[,.!?;，。！？；]/u)
      .at(-1)
      ?.trim() ?? '';
  const after = term.slice(position + candidate.length).trimStart();
  if (/\p{Script=Han}/u.test(candidate)) {
    // "发布后" names a point in time, not a request to release.
    if (
      /^(?:思想|原理|方面|设计|方式|机制|细节|情况|结果|意见|结论|报告|方案|是否|合理|后|前|时|中|之后|之前|期间)/u.test(
        after,
      )
    ) {
      return true;
    }
    // Only verbs that are themselves action aliases may demote what follows them to an object;
    // otherwise removing an alias would leave a verb that suppresses routing without providing any.
    return /(?:分析|评价|评审|审查|审视|研究|讨论)\s*$/u.test(before);
  }
  return /^(?:result|results|report|reports|feedback|finding|findings)\b/u.test(after);
}

/**
 * "Prompt 的优化" nominalizes the verb into the subject under discussion. This demotes action
 * aliases only; concept aliases are routinely introduced by the same possessive marker
 * ("仓库的模块关系"), where they name exactly what the request is about.
 */
function routingActionIsPossessiveNoun(term: string, position: number): boolean {
  return /的\s*$/u.test(term.slice(Math.max(0, position - 8), position));
}

export interface ContinuationEvidence {
  /** The request is an explicit same-thread "do the same for <object>" continuation. */
  continuation: boolean;
  /** The concrete target the prior action is repeated against, preserved verbatim. */
  object: string | null;
  /** Any trailing clause after the object; it must not request a new action. */
  remainder: string;
}

/**
 * Detect a bounded, explicit continuation ("Now do the same for <object>" and the CJK
 * equivalent). This is deliberately narrow: it only fires on the literal "do the same"
 * construction with a concrete object, so fuzzy or unrelated requests never inherit an intent.
 * The object is read from the raw text so path punctuation (hyphens, dots) is preserved.
 */
export function continuationRequestEvidence(rawTerm: string): ContinuationEvidence {
  const term = rawTerm.trim();
  const english = /^(?:now\s+)?do\s+the\s+same\s+(?:for|with|to)\s+(\S+)([\s\S]*)$/i.exec(term);
  const chinese =
    /^(?:现在|接下来|接着)?(?:对|把|将)\s*(\S+)\s+(?:也)?做同样的?(?:处理|操作|修改|变更|改动)?[。.]?([\s\S]*)$/u.exec(
      term,
    );
  const match = english ?? chinese;
  if (!match) return { continuation: false, object: null, remainder: '' };
  const object = (match[1] ?? '').replace(/[.;,;。，]+$/u, '');
  if (!object) return { continuation: false, object: null, remainder: '' };
  return { continuation: true, object, remainder: (match[2] ?? '').trim() };
}

export function matchesRoutingTerm(trigger: string, term: string): boolean {
  const candidate = normalizeRoutingText(trigger);
  if (!candidate) return false;
  return routingMatchPositions(candidate, term).some(
    (position) =>
      !routingMatchIsNegated(term, position) &&
      !routingMatchIsControlDirective(term, position, candidate),
  );
}

/**
 * Match a reasoning alias only when it is an actionable concept. Illustrative,
 * nominal, and negated mentions are retained as context but do not activate a
 * mode. A quoted span activates when the request explicitly prescribes using it.
 */
export function matchesReasoningTerm(trigger: string, term: string): boolean {
  const candidate = normalizeRoutingText(trigger);
  if (!candidate) return false;
  return routingMatchPositions(candidate, term).some(
    (position) =>
      !routingMatchIsNegated(term, position) &&
      (!routingMatchIsQuoted(term, position) || routingQuoteIsPrescribed(term, position)) &&
      !routingMatchIsIllustrative(term, position) &&
      !routingMatchIsNominalReference(candidate, term, position),
  );
}

export function playbookAliasEvidence(trigger: string, term: string): PlaybookAliasEvidence {
  const candidate = normalizeRoutingText(trigger);
  const evidence = {
    mentioned: false,
    negated: false,
    requested: false,
    specific: false,
    coordinated: false,
  };
  if (!candidate) return evidence;
  for (const position of routingMatchPositions(candidate, term)) {
    if (routingMatchIsQuoted(term, position) || routingMatchIsIllustrative(term, position))
      continue;
    evidence.mentioned = true;
    if (routingMatchIsNegated(term, position)) {
      evidence.negated = true;
      continue;
    }
    const after = term.slice(position + candidate.length).trimStart();
    if (
      (routingMatchIsNominalReference(candidate, term, position) &&
        !routingAliasIsSymptomCompound(candidate)) ||
      routingActionIsPossessiveNoun(term, position) ||
      routingVerifyIsAssumption(candidate, after) ||
      routingReviewIsDesignComparison(candidate, after)
    )
      continue;
    const specific = routingAliasIsSpecific(candidate);
    const prefix =
      term
        .slice(0, position)
        .split(/[,.!?;，。！？；]/u)
        .at(-1)
        ?.trim() ?? '';
    if (
      routingMatchIsRequestedAction(candidate, term, position) ||
      routingResearchIsRequestedByComparisonVerb(candidate, prefix) ||
      (specific && routingAliasIsSymptomCompound(candidate))
    ) {
      evidence.requested = true;
      evidence.specific = evidence.specific || specific;
      evidence.coordinated = evidence.coordinated || routingMatchIsCoordinated(candidate, prefix);
    }
  }
  return evidence;
}
