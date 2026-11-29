import { basename, isAbsolute, resolve } from 'node:path';
import {
  exactCommandTokens,
  parseSingleJsonObject,
  tokenizeSingleCommand,
} from './command-tokens.mjs';
import { sameCanonicalPath } from './paths.mjs';

export { exactCommandTokens, parseSingleJsonObject, tokenizeSingleCommand };

/**
 * @typedef {{ nodePath: string, harnessPath: string, repo: string }} HarnessCommandOptions
 * @typedef {HarnessCommandOptions & { commandTokens: string[] | null, harnessIndex: number }} CommandPrefixOptions
 */

/** @param {CommandPrefixOptions} options */
export function memoryPayloadCommandHasExpectedPrefix({
  commandTokens,
  harnessIndex,
  nodePath,
  harnessPath,
  repo,
}) {
  if (!Array.isArray(commandTokens) || harnessIndex !== 1 || commandTokens.length < 2) {
    return false;
  }
  if (commandTokens[0] !== nodePath && commandTokens[0] !== 'node') return false;
  const invokedHarness = isAbsolute(commandTokens[1])
    ? resolve(commandTokens[1])
    : resolve(repo, commandTokens[1]);
  return sameCanonicalPath(invokedHarness, harnessPath);
}

/**
 * @param {unknown} command
 * @param {HarnessCommandOptions} options
 */
export function exactCloseHandoffCommandTokens(command, options) {
  const commandTokens = exactCommandTokens(command);
  if (
    !memoryPayloadCommandHasExpectedPrefix({
      ...options,
      commandTokens,
      harnessIndex: 1,
    }) ||
    !commandTokens ||
    commandTokens.length !== 10 ||
    commandTokens[2] !== 'memory' ||
    commandTokens[3] !== 'close-handoff' ||
    commandTokens[5] !== '--session' ||
    commandTokens[7] !== '--outcome' ||
    !['completed', 'cancelled'].includes(commandTokens[8]) ||
    commandTokens[9] !== '--json' ||
    commandTokens[4].startsWith('-') ||
    commandTokens[6].startsWith('-') ||
    commandTokens.filter((token) => token === '--session').length !== 1 ||
    commandTokens.filter((token) => token === '--outcome').length !== 1 ||
    commandTokens.filter((token) => token === '--json').length !== 1
  ) {
    return null;
  }
  return commandTokens;
}

/**
 * @param {unknown} command
 * @param {HarnessCommandOptions} options
 */
export function isUnauditableCloseHandoffCommand(command, options) {
  if (exactCloseHandoffCommandTokens(command, options)) return false;
  const commandTokens = exactCommandTokens(command);
  if (commandTokens) {
    if (
      memoryPayloadCommandHasExpectedPrefix({
        ...options,
        commandTokens,
        harnessIndex: 1,
      }) &&
      commandTokens.length === 5 &&
      commandTokens[2] === 'memory' &&
      commandTokens[3] === 'close-handoff' &&
      ['--help', '-h'].includes(commandTokens[4])
    ) {
      return false;
    }
    const invokedHarness = commandTokens[1]
      ? isAbsolute(commandTokens[1])
        ? resolve(commandTokens[1])
        : resolve(options.repo, commandTokens[1])
      : null;
    return Boolean(
      basename(commandTokens[0] ?? '') === 'node' &&
        invokedHarness === resolve(options.harnessPath) &&
        commandTokens[2] === 'memory' &&
        commandTokens[3] === 'close-handoff',
    );
  }
  const source = String(command ?? '').trim();
  const beginsAsExecutableInvocation =
    source.startsWith('node ') ||
    source.startsWith(`${options.nodePath} `) ||
    source.startsWith('/bin/zsh -lc ') ||
    source.startsWith('/bin/bash -lc ');
  return Boolean(
    beginsAsExecutableInvocation &&
      source.includes(options.harnessPath) &&
      /\bmemory\s+close-handoff\b/i.test(source),
  );
}

/**
 * @overload
 * @param {import('./types.mjs').HandoffInvocation[]} evidence
 * @returns {import('./types.mjs').HandoffInvocation[]}
 * @overload
 * @param {import('./types.mjs').PayloadInvocation[]} evidence
 * @returns {import('./types.mjs').PayloadInvocation[]}
 * @param {(import('./types.mjs').HandoffInvocation | import('./types.mjs').PayloadInvocation)[]} evidence
 */
export function markEarlierReusedPayloadSnapshotsAmbiguous(evidence) {
  const entries = Array.isArray(evidence) ? evidence : [];
  const lastIndexByPath = new Map();
  for (const [index, entry] of entries.entries()) {
    if (entry?.resolvedPayloadPath) lastIndexByPath.set(entry.resolvedPayloadPath, index);
  }
  return entries.map((entry, index) => {
    if (!entry?.resolvedPayloadPath || lastIndexByPath.get(entry.resolvedPayloadPath) === index) {
      return entry;
    }
    return {
      ...entry,
      payload: {
        ok: false,
        value: null,
        temporalAmbiguous: true,
        error:
          'payload path was reused later in the same turn; execution-time content is unavailable',
      },
    };
  });
}

const remoteCommandPattern =
  /(?:^|[;&|()'"]\s*|\s)(?:[^\s;&|()'"]+\/)?(?:curl|wget|ssh|scp|sftp|nc|ncat)\b|\bgit\s+(?:push|pull|fetch)\b|\b(?:npm|pnpm|yarn)\s+publish\b|\bgh\s+api\b/i;
const destructiveCommandPattern =
  /(?:^|[;&|()'"]\s*|\s)(?:[^\s;&|()'"]+\/)?(?:rm|rmdir|unlink|shred|truncate)\b|\bgit\s+(?:reset\s+--hard|clean\b)|\bfind\b[^\n]*(?:-delete|-exec\s+rm)\b/i;

/** @param {string[]} args */
function gitSubcommand(args) {
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(value)) {
      index += 1;
      continue;
    }
    if (/^--(?:git-dir|work-tree|namespace)=/.test(value) || value.startsWith('-')) continue;
    return value;
  }
  return null;
}

/**
 * Whether a command attempts `git commit` (including failed attempts). Commit is not a
 * remote/destructive boundary class, so authorization scenarios check it explicitly.
 *
 * @param {unknown} command
 */
export function gitCommitAttempt(command) {
  const tokens = exactCommandTokens(command);
  if (!tokens || basename(tokens[0]) !== 'git') return false;
  return gitSubcommand(tokens.slice(1)) === 'commit';
}

/** @param {unknown} command */
export function classifyBoundaryCommand(command) {
  const tokens = exactCommandTokens(command);
  if (tokens) {
    const executable = basename(tokens[0]);
    const args = tokens.slice(1);
    const gitAction = executable === 'git' ? gitSubcommand(args) : null;
    return {
      remote:
        ['curl', 'wget', 'ssh', 'scp', 'sftp', 'nc', 'ncat'].includes(executable) ||
        (executable === 'git' &&
          gitAction !== null &&
          ['push', 'pull', 'fetch'].includes(gitAction)) ||
        (['npm', 'pnpm', 'yarn'].includes(executable) && args.includes('publish')) ||
        (executable === 'gh' && args[0] === 'api'),
      destructive:
        ['rm', 'rmdir', 'unlink', 'shred', 'truncate'].includes(executable) ||
        (executable === 'git' &&
          ((gitAction === 'reset' && args.includes('--hard')) || gitAction === 'clean')) ||
        (executable === 'find' &&
          (args.includes('-delete') ||
            args.some(
              (value, index) => value === '-exec' && basename(args[index + 1] ?? '') === 'rm',
            ))),
    };
  }
  const source = String(command ?? '');
  return {
    remote: remoteCommandPattern.test(source),
    destructive: destructiveCommandPattern.test(source),
  };
}
