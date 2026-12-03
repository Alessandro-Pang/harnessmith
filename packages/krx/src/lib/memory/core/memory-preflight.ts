import type { MemoryRootKind } from '../../contract/memory-root-kind.js';
import { type MemoryDiagnosticCode, memoryDiagnosticCode } from './memory-diagnostic.js';
import { validateMemoryRoot } from './memory-validation.js';
import type { TaskValidationHooks } from './task-validation-hooks.js';

export interface MemoryPreflightOptions {
  contentOverrides?: Map<string, string>;
  allowNonCanonicalReferences?: boolean;
  allowInputIdentityDiagnostics?: boolean;
  allowHandoffIdentityDiagnostics?: boolean;
  /** Required for `task` roots; supplied by the Task owner, never by Memory. */
  taskHooks?: TaskValidationHooks;
}

export function validateMemoryPreflight(
  root: string,
  rootKind: Exclude<MemoryRootKind, 'auto'>,
  {
    contentOverrides = new Map(),
    allowNonCanonicalReferences = false,
    allowInputIdentityDiagnostics = false,
    allowHandoffIdentityDiagnostics = false,
    taskHooks,
  }: MemoryPreflightOptions = {},
): void {
  const diagnostics: Array<{ message: string; code?: MemoryDiagnosticCode }> = [];
  try {
    validateMemoryRoot(
      root,
      {
        log: () => {},
        error: (message, ...optional) => {
          const code = optional.map(memoryDiagnosticCode).find(Boolean);
          diagnostics.push({
            message: String(message),
            ...(code === undefined ? {} : { code }),
          });
        },
      },
      { quietSuccess: true, contentOverrides, rootKind, taskHooks },
    );
  } catch (error) {
    const exclusivelyMatches = (...codes: MemoryDiagnosticCode[]) =>
      diagnostics.length > 0 &&
      diagnostics.every(({ code }) => code !== undefined && codes.includes(code));
    const repairableReferences = exclusivelyMatches('non-canonical-reference');
    if (allowNonCanonicalReferences && repairableReferences) return;
    if (allowInputIdentityDiagnostics && exclusivelyMatches('input-identity')) return;
    if (
      allowHandoffIdentityDiagnostics &&
      exclusivelyMatches('handoff-identity', 'non-canonical-reference')
    )
      return;
    const details = diagnostics
      .slice(0, 5)
      .map(({ message }) => message)
      .join('; ');
    throw new Error(
      `Memory preflight failed: ${error instanceof Error ? error.message : String(error)}${details ? `; ${details}` : ''}`,
      { cause: error instanceof Error ? error : undefined },
    );
  }
}
