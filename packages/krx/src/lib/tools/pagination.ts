/**
 * Bounded result-limit and pagination contract shared by the read-only tool
 * projections (list/select). The limit is a small positive integer; the cursor
 * is a plain offset so a truncated report always names where the next page begins.
 */
export function resolveToolLimit(value: number | undefined, fallback = 5): number {
  const resolved = value ?? fallback;
  if (!Number.isInteger(resolved) || resolved < 1 || resolved > 10)
    throw new Error('Tool result limit must be an integer from 1 to 10');
  return resolved;
}

export function paginateToolResults<T>(
  items: readonly T[],
  bound: number,
): {
  page: T[];
  total: number;
  returned: number;
  truncated: boolean;
  nextCursor: string | null;
} {
  const page = items.slice(0, bound);
  const truncated = items.length > page.length;
  return {
    page,
    total: items.length,
    returned: page.length,
    truncated,
    nextCursor: truncated ? String(page.length) : null,
  };
}
