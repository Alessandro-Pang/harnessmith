import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';

/**
 * Shared frontmatter fixtures for the memory document-rule and root-validation
 * suites. Every root lives in a fresh temporary directory cleaned up per test.
 */
export function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'krx-document-rules-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function yamlValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => JSON.stringify(item)).join(', ')}]`;
  if (typeof value === 'string') return JSON.stringify(value);
  return String(value);
}

export function doc(metadata: Map<string, unknown>, body: string): string {
  const lines = [...metadata.entries()].map(([key, value]) => `${key}: ${yamlValue(value)}`);
  return `---\n${lines.join('\n')}\n---\n${body}`;
}

export function baseMetadata(overrides: Record<string, unknown> = {}): Map<string, unknown> {
  return new Map<string, unknown>([
    ['title', 'Fixture note'],
    ['description', 'Fixture note description'],
    ['type', 'decision'],
    ['memory-kind', 'distilled'],
    ['status', 'active'],
    ['owners', ['test-owner']],
    ['created', '2026-11-29'],
    ['updated', '2026-11-29'],
    ['project', 'project'],
    ['tags', ['test']],
    ['scope', []],
    ['source-refs', []],
    ['source-of-truth', false],
    ['schema-version', 1],
    ...Object.entries(overrides),
  ]);
}
