/** Replace known uppercase placeholders once and preserve unknown or inherited names. */
export function replaceTemplateTokens(content: string, values: Record<string, string>): string {
  return content.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key) =>
    Object.hasOwn(values, key) ? String(values[key]) : match,
  );
}
