import { createHash } from 'node:crypto';
import { parseFrontmatterDocument } from '../../contract/frontmatter.js';
import { markdownFiles, memoryReference, readMemoryDocument } from '../core/memory-path.js';
import {
  contentMemoryReferences,
  isOpaqueMemoryContent,
  metadataReferences,
} from '../core/memory-validation.js';

export interface CurationDocument {
  reference: string;
  name: string;
  type: string;
  kind: string;
  status: string;
  expires?: string;
  retention?: string;
  workstream?: string;
  session?: string;
  taskId?: string;
  sourceRefs: string[];
  references: string[];
  sourceDigest: string;
}

export function canonicalMemoryReference(reference: string): string {
  return reference
    .replace(/^memory:/, '')
    .replace(/\.md$/, '')
    .toLowerCase();
}

function optionalString(metadata: Map<string, unknown>, field: string): string | undefined {
  const value = metadata.get(field);
  return typeof value === 'string' ? value : undefined;
}

export function loadCurationDocuments(memoryRoot: string): CurationDocument[] {
  return markdownFiles(memoryRoot, { archive: false }).map((path) => {
    const content = readMemoryDocument(path);
    const parsed = parseFrontmatterDocument(content);
    const sourceRefs = parsed.metadata.get('source-refs');
    const bodyReferences = isOpaqueMemoryContent(parsed.metadata, { root: memoryRoot, path })
      ? []
      : contentMemoryReferences(content);
    const expires = optionalString(parsed.metadata, 'expires');
    const retention = optionalString(parsed.metadata, 'retention');
    const workstream = optionalString(parsed.metadata, 'workstream');
    const session =
      optionalString(parsed.metadata, 'session-base') ??
      optionalString(parsed.metadata, 'session-id') ??
      optionalString(parsed.metadata, 'session');
    const taskId = optionalString(parsed.metadata, 'task-id');
    return {
      reference: `memory:${memoryReference(memoryRoot, path)}`,
      name: memoryReference(memoryRoot, path),
      type: String(parsed.metadata.get('type') || ''),
      kind: String(parsed.metadata.get('memory-kind') || ''),
      status: String(parsed.metadata.get('status') || ''),
      ...(expires === undefined ? {} : { expires }),
      ...(retention === undefined ? {} : { retention }),
      ...(workstream === undefined ? {} : { workstream }),
      ...(session === undefined ? {} : { session }),
      ...(taskId === undefined ? {} : { taskId }),
      sourceRefs: Array.isArray(sourceRefs)
        ? sourceRefs.filter((entry): entry is string => typeof entry === 'string')
        : [],
      references: [...bodyReferences, ...metadataReferences(parsed.metadata)].map(
        canonicalMemoryReference,
      ),
      sourceDigest: `sha256:${createHash('sha256').update(content).digest('hex')}`,
    };
  });
}
