import { randomUUID } from 'node:crypto';

/**
 * Schema 2 identity contract (WP1 T01-06).
 *
 * `memoryId` is a device-independent random identity; SQLite rowid, file paths
 * and auto-increment sequences must never become the sync identity. Namespace
 * ids use a portable safe encoding because raw namespaces contain `:`.
 */
export const memorySchemaVersion = 2 as const;

const memoryIdPattern = /^mem_[a-f0-9]{32}$/;
const projectIdPattern = /^prj_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

export type MemoryNamespace = 'global' | 'global:shared' | `project:${string}`;

export function newMemoryId(): string {
  return `mem_${randomUUID().replaceAll('-', '')}`;
}

export function isMemoryId(value: unknown): value is string {
  return typeof value === 'string' && memoryIdPattern.test(value);
}

export function assertMemoryId(value: unknown): asserts value is string {
  if (!isMemoryId(value)) {
    throw new Error(`Invalid memoryId: ${String(value)}`);
  }
}

export function isMemoryNamespace(value: unknown): value is MemoryNamespace {
  if (value === 'global' || value === 'global:shared') return true;
  return (
    typeof value === 'string' &&
    value.startsWith('project:') &&
    projectIdPattern.test(value.slice('project:'.length))
  );
}

export function assertMemoryNamespace(value: unknown): asserts value is MemoryNamespace {
  if (!isMemoryNamespace(value)) {
    throw new Error(`Invalid memory namespace: ${String(value)}`);
  }
}

export function projectNamespace(projectId: string): MemoryNamespace {
  const namespace = `project:${projectId}`;
  assertMemoryNamespace(namespace);
  return namespace;
}

/**
 * Portable safe encoding of a namespace for directory/resource names. The
 * closed namespace grammar makes the encoding injective: `global`,
 * `global-shared`, and `project-prj_<uuid>` can never collide.
 */
export function namespaceId(namespace: MemoryNamespace): string {
  assertMemoryNamespace(namespace);
  if (namespace === 'global') return 'global';
  if (namespace === 'global:shared') return 'global-shared';
  return `project-${namespace.slice('project:'.length)}`;
}

export function namespaceFromId(id: string): MemoryNamespace {
  if (id === 'global') return 'global';
  if (id === 'global-shared') return 'global:shared';
  if (id.startsWith('project-')) {
    const namespace = `project:${id.slice('project-'.length)}`;
    assertMemoryNamespace(namespace);
    return namespace;
  }
  throw new Error(`Invalid namespace id: ${id}`);
}

/** Canonical relative body path for a document inside its managed root. */
export function documentBodyPath(namespace: MemoryNamespace, memoryId: string): string {
  assertMemoryId(memoryId);
  return `content/${namespaceId(namespace)}/${memoryId}.md`;
}

export function bodyPathMatchesIdentity(
  bodyPath: string,
  namespace: MemoryNamespace,
  memoryId: string,
): boolean {
  return bodyPath === documentBodyPath(namespace, memoryId);
}

/** Reference form used by derived Core and bootstrap recommendations. */
export function documentReference(bodyPath: string): string {
  return `memory:${bodyPath.replace(/\.md$/, '')}`;
}
