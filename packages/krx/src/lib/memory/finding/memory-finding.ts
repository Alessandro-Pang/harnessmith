import { typedContentDigest } from '../input/memory-input.js';

export type FindingKind = 'analysis' | 'review' | 'research';

export function findingDigest(kind: FindingKind, conclusion: string): string {
  return typedContentDigest(kind, conclusion);
}

export function findingSection(body: string, heading: string): string | undefined {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return body
    .match(new RegExp(`(?:^|\\n)# ${escaped}\\n\\n([\\s\\S]*?)(?=\\n# |$)`, 'u'))?.[1]
    ?.trim();
}
