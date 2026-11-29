/**
 * Validation root kind for Memory documents. `auto` accepts either managed
 * layout, `global` is the personal memoryHome shape, `project` is the central
 * project store shape (profile.md is only permitted outside project roots) and
 * `task` is the independent Task work-state store beside the Memory root.
 */
export type MemoryRootKind = 'auto' | 'global' | 'project' | 'task';
