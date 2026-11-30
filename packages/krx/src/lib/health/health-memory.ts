import { errorMessage } from '@kyrbis/shared/errors/error-message';
import type { Runtime } from '../../types.js';
import { resolveProjectMemoryContext } from '../memory/project/project-memory-context.js';
import { storageCheck } from '../memory/storage/check/storage-check.js';
import { detectStorageLayout } from '../memory/storage/storage-layout.js';
import type { HealthCheck } from './health-types.js';

/**
 * Schema 2 Memory health: the managed SQLite store is the only fact source.
 * `storageCheck` covers SQLite integrity, the schema contract, DB↔body
 * identity/digest, the derived Core reachability and the profile/Core
 * projection consistency. The legacy README/core/profile trio is never
 * inspected; legacy and unmanaged layouts fail closed.
 */
export function memoryHealth(id: string, root: string): HealthCheck {
  let layout: ReturnType<typeof detectStorageLayout>;
  try {
    layout = detectStorageLayout(root);
  } catch (error) {
    return { id, status: 'failed', message: errorMessage(error), details: [root] };
  }
  if (layout === 'absent') {
    return { id, status: 'failed', message: `Memory root is not initialized: ${root}` };
  }
  if (layout === 'legacy') {
    return {
      id,
      status: 'failed',
      message:
        'Unsupported schema for Memory root layout: found legacy-markdown, expected 2; old data is not read, migrated or deleted',
      details: [root],
    };
  }
  if (layout === 'occupied') {
    return {
      id,
      status: 'failed',
      message: `Memory root layout is occupied by unmanaged content: ${root}`,
      details: [root],
    };
  }
  try {
    const report = storageCheck(root);
    if (!report.valid) {
      return {
        id,
        status: 'failed',
        message: `Memory storage has ${report.issues.length} issue(s)`,
        details: report.issues,
      };
    }
    return {
      id,
      status: 'passed',
      message: `Memory storage is valid (schema 2, ${report.totalDocuments} document(s))`,
    };
  } catch (error) {
    return {
      id,
      status: 'failed',
      message: errorMessage(error),
      details: [root],
    };
  }
}

export function projectMemoryHealth(runtime: Runtime, projectRoot: string): HealthCheck {
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  if (context.resolution === 'conflict') {
    return {
      id: 'project-memory',
      status: 'failed',
      message: 'Project Memory context is conflict; the central store or projection is unavailable',
      details: [context.memoryRoot],
    };
  }
  return memoryHealth('project-memory', context.memoryRoot);
}
