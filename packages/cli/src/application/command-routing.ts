import type { KyrbisCommand } from '../app/program.js';

type CommandRoute = 'direct' | 'adapter';
export type AdapterCommand = Exclude<KyrbisCommand, 'capabilities' | 'export' | 'import'>;

const directCommands = new Set<KyrbisCommand>(['capabilities', 'export', 'import']);

/** Classify commands before execution so adapter resolution stays outside direct commands. */
export function commandRoute(command: KyrbisCommand): CommandRoute {
  return directCommands.has(command) ? 'direct' : 'adapter';
}
