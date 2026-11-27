import type { MemoryRootKind } from './memory-autopilot-document-rules.js';
import type { ProjectMemoryContext, ProjectMemoryRootKind } from './project-memory-context.js';

/**
 * Maps a resolved Project Memory root kind onto the validation root kind.
 *
 * The mapping is intentionally exhaustive so future root kinds cannot silently
 * inherit global semantics. `central-project` keeps `project` semantics: that is
 * what keeps `profile.md` (permitted only outside `project` roots) out of central
 * stores, exactly as for legacy project roots.
 */
export function memoryRootKindForContext(
  context: ProjectMemoryContext,
): Exclude<MemoryRootKind, 'auto'> {
  const kind: ProjectMemoryRootKind = context.rootKind;
  switch (kind) {
    case 'global-personal':
      return 'global';
    case 'legacy-project':
    case 'central-project':
      return 'project';
  }
}

/**
 * Returns the checkout root for a project Memory context. Project transactions
 * always resolve a non-null `projectRoot`; global personal memory has none and
 * must not be treated as a project.
 */
export function contextProjectRoot(context: ProjectMemoryContext): string {
  if (context.projectRoot === null) {
    throw new Error('Project memory context has no project root (global personal memory)');
  }
  return context.projectRoot;
}
