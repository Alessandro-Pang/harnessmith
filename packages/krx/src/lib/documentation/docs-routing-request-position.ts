/** Explaining is a byproduct of any other action, so it never adds a second coordinated request. */
const explanatoryAliases = new Set(['explain', '讲解', '说明', '解释']);

/**
 * Compound aliases name a domain rather than reuse a common verb, so they can
 * outrank a generic verb in the same clause. High-loss aliases such as
 * remote-write stay mention-only unless they sit in a request position.
 */
export function routingMatchIsCoordinated(candidate: string, prefix: string): boolean {
  if (explanatoryAliases.has(candidate)) return false;
  if (/(?:^|[^\p{L}\p{N}])(?:and(?:\s+then)?|then|plus|also)$/u.test(prefix)) return true;
  return /(?:并且?|然后|接着|再|顺便)$/u.test(prefix);
}

/**
 * Whether a matched alias sits in a request position: the clause start, an
 * explicit polite or imperative prefix, a coordinated position, or a bare
 * disposal construction. Everything else is a mention, never a request.
 */
export function routingMatchIsRequestedAction(
  candidate: string,
  term: string,
  position: number,
): boolean {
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
  // A bare disposal construction ("把 X 重构", "将 X 迁移", "给 X 加一个", "对 X 进行评审") is an
  // imperative on its own: the object phrase is bounded and the preposition can never be a
  // nominal marker, so no polite prefix is required. "对应的 …" stays nominal.
  if (/^(?:把|将|给|对)(?!\s*的)[\p{Script=Han}\p{L}\p{N} ._/-]{0,24}$/u.test(prefix)) return true;
  // "跑一下 X" / "运行一下 X" is the colloquial imperative for executing an existing check.
  if (/^(?:跑一下|跑一遍|运行一下|执行一下)$/u.test(prefix)) return true;
  return /^(?:(?:(?:请你?|请帮忙|请协助|帮我|给我|我想(?:要)?|我需要|我希望|希望你?|现在|继续|重新|开始|进行|执行|来|需要|要求|想要|逐个|并|只)\s*)+(?:[把将给][\p{Script=Han}\p{L}\p{N} ._-]{0,24})?|(?:结合|基于|根据)[\p{L}\p{N} ._-]{0,40}(?:来)?|(?:直到|直至)[\p{Script=Han}\p{L}\p{N} ._-]{0,16})$/u.test(
    prefix,
  );
}
