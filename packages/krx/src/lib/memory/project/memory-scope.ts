/**
 * Unified Memory scope parser (global / project / shared).
 *
 * One grammar for every `memory *` and bootstrap entry point:
 * - named scope `global`  → the independent global personal root;
 * - named scope `shared`  → the global root filtered to the `global:shared`
 *   namespace (a read filter, never a separate root);
 * - named scope `project` → not a usable literal; it fails closed with a
 *   CLI_USAGE error naming the precise alternative commands;
 * - `--global` / `--project <path>` flags and positional paths stay compatible
 *   (`.` means the current project). An omitted positional is undefined, not
 *   `.`: only the omitted form may combine with the flags, while an explicit
 *   `.` plus `--global`/`--project` is a conflict. Conflicting forms are
 *   CLI_USAGE errors.
 */

/**
 * Usage failure classified as CLI_USAGE (exit 2) by the launcher error
 * contract. Duck-typed by name across the Runtime bundle boundary, the same
 * way SafePathError survives it; the message always names a usable command.
 */
export class CliUsageError extends Error {
  readonly code = 'CLI_USAGE';
  readonly exitCode = 2;

  constructor(message: string) {
    super(message);
    this.name = 'CliUsageError';
  }
}

export interface MemoryScopeOptions {
  global?: boolean;
  project?: string;
}

export type ParsedMemoryScope =
  | { kind: 'global' }
  | { kind: 'shared' }
  | { kind: 'project'; path: string };

/**
 * Normalize one scope input plus optional flags. `command` is the invoking
 * command line (e.g. `krx memory status`) so every usage error can name the
 * exact alternative instead of a generic hint.
 *
 * An omitted positional (undefined/empty, Commander's default for `[scope]`)
 * is different from an explicit `.`: only the omitted form may combine with
 * `--global`/`--project`. An explicit `.` always means the current project and
 * conflicts with the flags, so a flagged root can never be written by accident.
 */
export function parseMemoryScope(
  input: string | undefined,
  { global: globalFlag = false, project: projectFlag }: MemoryScopeOptions = {},
  command = 'krx memory',
): ParsedMemoryScope {
  if (globalFlag && projectFlag !== undefined) {
    throw new CliUsageError(
      `${command}: --global and --project are mutually exclusive; use ${command} --global or ${command} --project <path>`,
    );
  }
  const omitted = input === undefined || input === '';
  const positional = omitted ? '.' : input;
  const explicitPositional = !omitted;
  if (globalFlag) {
    if (explicitPositional) {
      throw new CliUsageError(
        `${command}: --global cannot be combined with a positional scope; use ${command} --global`,
      );
    }
    return { kind: 'global' };
  }
  if (projectFlag !== undefined) {
    if (explicitPositional) {
      throw new CliUsageError(
        `${command}: --project cannot be combined with a positional scope; use ${command} --project <path>`,
      );
    }
    if (projectFlag === '') {
      throw new CliUsageError(`${command}: --project requires a non-empty path`);
    }
    return { kind: 'project', path: projectFlag };
  }
  if (positional === 'global') return { kind: 'global' };
  if (positional === 'shared') return { kind: 'shared' };
  if (positional === 'project') {
    throw new CliUsageError(
      `Scope 'project' is not a usable literal. Use ${command} --project <path>, ${command} <path>, or ${command} . for the current project.`,
    );
  }
  return { kind: 'project', path: positional };
}
