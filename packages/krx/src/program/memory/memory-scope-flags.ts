import type { Command } from 'commander';

export interface ScopeFlagOptions {
  global?: boolean;
  project?: string;
}

/** Unified --global / --project scope flags; positional <scope> stays compatible. */
export function addScopeFlags(command: Command): Command {
  return command
    .option('--global', 'target the independent global personal Memory root')
    .option('--project <path>', 'target one bound project by path');
}
