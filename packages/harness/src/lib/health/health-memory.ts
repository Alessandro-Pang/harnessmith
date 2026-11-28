import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { errorMessage } from '@harnessmith/shared/errors/error-message';
import type { Io, Runtime } from '../../types.js';
import type { MemoryRootKind } from '../contract/memory-root-kind.js';
import { memoryRootKindForContext } from '../memory/core/memory-root-kind.js';
import { validateMemoryRoot } from '../memory/core/memory-validation.js';
import {
  memoryMaintenanceReport,
  memoryMaintenanceWarnings,
} from '../memory/maintenance/memory-maintenance.js';
import { resolveProjectMemoryContext } from '../memory/project/project-memory-context.js';
import { workflowRelationsForProject } from '../workflow/workflow-relations.js';
import type { HealthCheck } from './health-types.js';

export function memoryHealth(
  id: string,
  root: string,
  today: string,
  requiredEntries: string[],
  rootKind: Exclude<MemoryRootKind, 'auto'>,
  projectRoot?: string | null,
): HealthCheck {
  if (!existsSync(root))
    return { id, status: 'failed', message: `Memory root is missing: ${root}` };
  const missingEntries = requiredEntries.filter((name) => !existsSync(join(root, name)));
  if (missingEntries.length > 0)
    return {
      id,
      status: 'failed',
      message: `Required memory entries are missing: ${missingEntries.join(', ')}`,
      details: missingEntries.map((name) => join(root, name)),
    };
  const details: string[] = [];
  const capture: Io = {
    log: (message = '') => details.push(String(message)),
    error: (message = '') => details.push(String(message)),
  };
  try {
    validateMemoryRoot(root, capture, { quietSuccess: true, rootKind });
    const maintenance = memoryMaintenanceReport(
      root,
      today,
      workflowRelationsForProject,
      projectRoot,
    );
    if (maintenance.unindexed.length > 0)
      return {
        id,
        status: 'failed',
        message: `${maintenance.unindexed.length} active memory document(s) are unindexed`,
        details: maintenance.unindexed,
      };
    const warnings = memoryMaintenanceWarnings(maintenance);
    return {
      id,
      status: warnings.length > 0 ? 'warning' : 'passed',
      message:
        warnings.length > 0
          ? 'Memory is valid with maintenance candidates'
          : 'Memory is valid and indexed',
      ...(warnings.length > 0 ? { details: warnings } : {}),
    };
  } catch (error) {
    return {
      id,
      status: 'failed',
      message: errorMessage(error),
      ...(details.length > 0 ? { details } : {}),
    };
  }
}

export function projectMemoryHealth(
  runtime: Runtime,
  projectRoot: string,
  today: string,
): HealthCheck {
  const context = resolveProjectMemoryContext(runtime, projectRoot);
  return memoryHealth(
    'project-memory',
    context.memoryRoot,
    today,
    ['README.md', 'core.md'],
    memoryRootKindForContext(context),
    context.projectRoot,
  );
}
