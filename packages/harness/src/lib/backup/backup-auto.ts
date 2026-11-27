import type { Io, Runtime } from '../../types.js';
import { readProjectBinding } from '../memory/project-registry-files.js';
import { runGitBackup } from './git-backup.js';
import { readGitBackupState } from './git-backup-store.js';

const taskWrites = new Set(['init', 'checkpoint', 'accept', 'verify', 'close']);
const memoryWrites = new Set([
  'capture-input',
  'capture-experience',
  'capture-finding',
  'handoff',
  'close-handoff',
  'close-input',
  'supersede',
  'archive',
]);
const confirmedMemoryWrites = new Set(['maintain', 'repair', 'curate', 'promote']);

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index >= 0) return args[index + 1];
  return args.find((argument) => argument.startsWith(`${name}=`))?.slice(name.length + 1);
}

export function automaticBackupProject(args: string[], cwd = process.cwd()): string | undefined {
  const [domain, action, scope] = args;
  if (!domain || !action || domain === 'backup') return undefined;
  if (domain === 'task' && taskWrites.has(action)) return option(args, '--project') ?? cwd;
  if (domain === 'init' && action === 'project') return scope ?? cwd;
  if (domain !== 'memory') return undefined;
  if (
    memoryWrites.has(action) ||
    (confirmedMemoryWrites.has(action) && args.includes('--yes')) ||
    (action === 'migrate' && args.includes('--apply'))
  ) {
    return !scope || scope === 'global' ? undefined : scope;
  }
  return undefined;
}

export function runAutomaticGitBackupAfterCli(runtime: Runtime, args: string[], io: Io): void {
  const projectRoot = automaticBackupProject(args);
  if (!projectRoot) return;
  try {
    const binding = readProjectBinding(runtime.stateRoot, projectRoot);
    if (!binding) return;
    const state = readGitBackupState(runtime.stateRoot, binding.projectId);
    if (!state?.enabled) return;
    runGitBackup(runtime, projectRoot);
  } catch {
    io.error('Automatic Git backup failed; local changes are preserved');
  }
}
