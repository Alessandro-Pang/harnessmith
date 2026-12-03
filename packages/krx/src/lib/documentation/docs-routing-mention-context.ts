/**
 * Mention-context classifiers shared by concept, reasoning, and playbook matching.
 * They decide whether a matched span is actionable context (a negated mention, an
 * example, a pure quotation, a prescribed quotation, or a CLI control directive).
 * All inputs are already normalized routing text.
 */

export function routingMatchIsNegated(term: string, position: number): boolean {
  const clause =
    term
      .slice(0, position)
      .split(/[,.!?;，。！？；]/u)
      .at(-1) ?? '';
  return /(?:\b(?:do\s+not|don't|not|never|without|no)\s+(?:\p{L}+\s+){0,2}|(?:不要|无需|不必|别|禁止|避免|不)(?:[\p{Script=Han}\p{L}\p{N}]+\s*){0,2})$/u.test(
    clause,
  );
}

// Everything between the example marker and the alias stays illustrative until a sentence ends, so
// the second item of "for example, review and implement" is not read as a request either.
export function routingMatchIsIllustrative(term: string, position: number): boolean {
  const prefix = term.slice(Math.max(0, position - 48), position);
  return /(?:\b(?:for example|e\.g|such as)[\p{L}\p{N}\s,;:'"]{0,40}|(?:例如|比如|譬如|举例(?:说明)?)[\p{Script=Han}\p{L}\p{N}\s、，：:；“”‘’「」『』"']{0,40})$/u.test(
    prefix,
  );
}

function routingQuotedSpanStart(term: string, position: number): number | null {
  for (const [open, close] of [
    ['“', '”'],
    ['‘', '’'],
    ['「', '」'],
    ['『', '』'],
  ] as const) {
    const opening = term.lastIndexOf(open, position);
    if (opening !== -1) {
      const closing = term.indexOf(close, opening + open.length);
      if (closing >= position) return opening;
    }
  }
  for (const quote of ['"', "'"] as const) {
    const before = term.slice(0, position).split(quote).length - 1;
    if (before % 2 === 1 && term.indexOf(quote, position) !== -1) {
      return term.lastIndexOf(quote, position);
    }
  }
  return null;
}

export function routingMatchIsQuoted(term: string, position: number): boolean {
  return routingQuotedSpanStart(term, position) !== null;
}

/**
 * A quoted span is actionable when the clause prescribes using it ("请使用“X”模式",
 * `use the "X" mode`, 按“复杂方案”实现). Pure references and explanations keep the
 * quotation illustrative; a negated prescription never activates.
 */
export function routingQuoteIsPrescribed(term: string, position: number): boolean {
  const opening = routingQuotedSpanStart(term, position);
  if (opening === null || routingMatchIsNegated(term, opening)) return false;
  const clause =
    term
      .slice(0, opening)
      .split(/[,.!?;，。！？；]/u)
      .at(-1)
      ?.trim() ?? '';
  return (
    /(?:请使用|请采用|使用|采用|运用|应用|按照|依照|根据|遵循|要求|指定|按|用)\s*$/u.test(clause) ||
    /\b(?:use|using|adopt|apply|employ|follow|per)(?:\s+the)?\s*$/u.test(clause)
  );
}

/**
 * A clause that imperatively invokes a CLI command ("运行 krx memory capture",
 * "执行 git commit", "run krx health") is a control directive: its tokens name the
 * control surface, not business concepts, so they must not load unrelated owners.
 */
export function routingMatchIsControlDirective(
  term: string,
  position: number,
  candidate: string,
): boolean {
  const clause =
    term
      .slice(0, position)
      .split(/[,.!?;，。！？；]/u)
      .at(-1) ?? '';
  return /^(?:[\p{Script=Han}\p{L}\p{N}\s]{0,12})?(?:运行|执行|调用|跑一下?|先跑|再跑|run|execute|invoke)\s+(?:krx|kyrbis|git|npm|pnpm|npx|node)\b/u.test(
    `${clause}${candidate}`,
  );
}
