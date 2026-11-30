import type { Io } from '../../../../types.js';
import type { MemoryRootKind } from '../../../contract/memory-root-kind.js';
import { isMemoryId, memorySchemaVersion } from '../../storage/memory-identity.js';
import type { TaskValidationHooks } from '../task-validation-hooks.js';

/**
 * Schema 2 Memory document gate. Memory metadata lives in SQLite; Markdown
 * bodies carry only the `schemaVersion: 2` + `memoryId` identity frontmatter.
 * The legacy frontmatter protocol (schema-version 1, scope, secondary version
 * fields) is rejected fail-closed — there is no legacy reader, dual-read or
 * migration. The Task work-state root owns its own Markdown protocol; the
 * engine receives it through Task owner hooks and fails closed without them.
 */
const legacyProtocolFields = [
  'schema-version',
  'scope',
  'memory-kind',
  'source-of-truth',
  'title',
  'description',
  'type',
  'owners',
  'created',
  'updated',
  'project',
  'tags',
  'source-refs',
] as const;

function hasLegacyProtocol(metadata: Map<string, unknown>): boolean {
  if (legacyProtocolFields.some((field) => metadata.has(field))) return true;
  for (const key of metadata.keys()) {
    if (key.endsWith('-schema-version')) return true;
  }
  return false;
}

function validateSchema2MemoryDocument(
  path: string,
  metadata: Map<string, unknown>,
  io: Io,
): number {
  if (hasLegacyProtocol(metadata)) {
    io.error(`Unsupported memory schema: legacy frontmatter is not read: ${path}`);
    return 1;
  }
  if (
    metadata.get('schemaVersion') !== memorySchemaVersion ||
    !isMemoryId(metadata.get('memoryId'))
  ) {
    io.error(
      `Unsupported memory schema: expected schemaVersion ${memorySchemaVersion} identity: ${path}`,
    );
    return 1;
  }
  return 0;
}

export function validateMemoryDocumentRules(
  root: string,
  path: string,
  content: string,
  body: string,
  metadata: Map<string, unknown>,
  io: Io,
  rootKind: MemoryRootKind = 'auto',
  taskHooks?: TaskValidationHooks,
): number {
  if (rootKind === 'task') {
    if (!taskHooks) {
      io.error(`Task work-state validation requires Task owner validation hooks: ${path}`);
      return 1;
    }
    return taskHooks.validateDocument(root, path, content, body, metadata, io);
  }
  return validateSchema2MemoryDocument(path, metadata, io);
}
