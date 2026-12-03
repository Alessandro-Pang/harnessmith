import type { Io } from '../../types.js';
import {
  type MemoryPreflightOptions,
  validateMemoryPreflight,
} from '../memory/core/memory-preflight.js';
import { validateMemoryRoot } from '../memory/core/memory-validation.js';
import { writeValidated } from '../memory/core/memory-write.js';
import { taskValidationHooks } from './task-validation-hooks.js';

/**
 * Task owner entry points for validating and writing the independent Task
 * work-state root. They compose the generic Memory engine with the Task
 * owner hooks; callers outside the Task owner must use these wrappers (or
 * pass the hooks explicitly) instead of bare `task` root kinds.
 */

/** Preflight the Task work-state root with the Task owner protocol. */
export function validateTaskPreflight(
  root: string,
  options: Omit<MemoryPreflightOptions, 'taskHooks'> = {},
): void {
  validateMemoryPreflight(root, 'task', { ...options, taskHooks: taskValidationHooks });
}

/** Validate the Task work-state root (check path) with the Task owner protocol. */
export function validateTaskWorkState(
  root: string,
  io: Io,
  {
    quietSuccess = false,
    contentOverrides = new Map(),
  }: { quietSuccess?: boolean; contentOverrides?: Map<string, string> } = {},
): void {
  validateMemoryRoot(root, io, {
    quietSuccess,
    contentOverrides,
    rootKind: 'task',
    taskHooks: taskValidationHooks,
  });
}

/** Commit Task work-state documents through the Memory engine with Task hooks. */
export function writeTaskValidated(
  root: string,
  entries: Array<{ path: string; content: string }>,
  io: Io,
): void {
  writeValidated(root, entries, io, { rootKind: 'task', taskHooks: taskValidationHooks });
}
