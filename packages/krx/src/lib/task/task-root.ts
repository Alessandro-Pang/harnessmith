import type { Runtime } from '../../types.js';
import { centralProjectTaskRoot } from '../memory/project/central-store.js';
import type { ProjectMemoryContext } from '../memory/project/project-memory-context.js';

/**
 * Read-only Task composition gate (design §4.4). Every combined Task read must
 * resolve the independent central Task root from a bound central project
 * identity. Unbound, global-personal and conflict contexts are rejected: there
 * is no checkout-local `.agent-docs` fallback and no global personal Memory
 * fallback for any Task read. Callers that degrade honestly (host signal
 * checkpoints, workflow relation reports) catch this error and report the Task
 * side as unavailable instead of reading a non-central root.
 */
export function boundCentralTaskRoot(runtime: Runtime, context: ProjectMemoryContext): string {
  if (
    context.rootKind !== 'central-project' ||
    context.resolution !== 'bound' ||
    !context.projectId
  ) {
    throw new Error(
      `Task store unavailable: project Memory context is ${context.resolution}; Task reads require a bound central project identity`,
    );
  }
  return centralProjectTaskRoot(runtime, context.projectId);
}
