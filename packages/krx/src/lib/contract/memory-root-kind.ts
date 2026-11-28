/**
 * Validation root kind for Memory documents. `auto` accepts either managed
 * layout, `global` is the personal memoryHome shape and `project` is the
 * central project store shape (profile.md is only permitted outside project
 * roots).
 */
export type MemoryRootKind = 'auto' | 'global' | 'project';
