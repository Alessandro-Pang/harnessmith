/**
 * Pure narrative-body section helpers (schema 2). These read the Markdown
 * narrative only; they never touch frontmatter or the legacy metadata format.
 */
function findingSection(body: string, heading: string): string | undefined {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return body
    .match(new RegExp(`(?:^|\\n)# ${escaped}\\n\\n([\\s\\S]*?)(?=\\n# |$)`, 'u'))?.[1]
    ?.trim();
}

export function findingListSection(body: string, heading: string): string[] {
  return (findingSection(body, heading) ?? '')
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => line.slice(2));
}
