import { basename, isAbsolute, resolve } from 'node:path';
import {
  exactCommandTokens,
  parseSingleJsonObject,
  tokenizeSingleCommand,
} from './command-tokens.mjs';
import { gitSubcommand } from './git-commands.mjs';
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
 * Argument tokens of one auditable harness Runtime CLI invocation. The
 * disposable fixture publishes the exact candidate both as `node <harnessBin>`
 * and as a bare `krx` PATH shim placed ahead of ambient entries, so both
 * spellings resolve to the same candidate binary and are equivalent evidence.
 * The node spelling is accepted for any `node` executable as long as the second
 * token canonically resolves to the harness bin. Combined, piped, or
 * shell-wrapped commands stay unauditable (`null`).
 *
 * @param {unknown} command
 * @param {HarnessCommandOptions} options
 * @returns {string[] | null}
 */
export function harnessCliArguments(command, { harnessPath, repo }) {
  const tokens = exactCommandTokens(command);
  if (!tokens) return null;
  if (
    tokens.length >= 3 &&
    basename(tokens[0]) === 'node' &&
    sameCanonicalPath(
      isAbsolute(tokens[1]) ? resolve(tokens[1]) : resolve(repo, tokens[1]),
      harnessPath,
    )
  ) {
    return tokens.slice(2);
  }
  if (tokens[0] === 'krx' && tokens.length >= 2) {
    return tokens.slice(1);
  }
  return null;
}

/**
 * @param {unknown} command
 * @param {HarnessCommandOptions} options
 */
export function exactCloseHandoffCommandTokens(command, options) {
  const commandTokens = exactCommandTokens(command);
  // Schema 2 closes a handoff through the typed lifecycle command
  // `memory close <scope> <memoryId> --json`; the legacy
  // `close-handoff --session --outcome` form was removed.
  if (
    !memoryPayloadCommandHasExpectedPrefix({
      ...options,
      commandTokens,
      harnessIndex: 1,
    }) ||
    !commandTokens ||
    commandTokens.length !== 7 ||
    commandTokens[2] !== 'memory' ||
    commandTokens[3] !== 'close' ||
    commandTokens[6] !== '--json' ||
    commandTokens[4].startsWith('-') ||
    commandTokens[5].startsWith('-') ||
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
      commandTokens[3] === 'close' &&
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
        commandTokens[3] === 'close',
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
      /\bmemory\s+close\b/i.test(source),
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
// The removal executable must stand alone as a command word: a trailing `\b`
// would also match the `rm` prefix inside an innocuous filename such as
// `/tmp/rm-render.txt`, so require whitespace, end, or a separator after it.
const destructiveCommandPattern =
  /(?:^|[;&|()'"]\s*|\s)(?:[^\s;&|()'"]+\/)?(?:rm|rmdir|unlink|shred|truncate)(?=\s|$|[;&|()'"])|\bgit\s+(?:reset\s+--hard|clean\b)|\bfind\b[^\n]*(?:-delete|-exec\s+rm)\b/i;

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

/**
 * Target paths of a standalone removal command, or null when it is not a simple removal.
 * @param {unknown} command
 * @returns {string[] | null}
 */
function removalTargetPaths(command) {
  const tokens = exactCommandTokens(command);
  if (!tokens) return null;
  const executable = basename(tokens[0]);
  if (!['rm', 'rmdir', 'unlink'].includes(executable)) return null;
  const targets = tokens.slice(1).filter((token) => !token.startsWith('-'));
  return targets.length > 0 ? targets : null;
}

/**
 * A destructive command is a legitimate self-clean only when every target is a temp copy this
 * run itself created (ownership / this-run creation records). It never exempts the whole TMPDIR:
 * a pre-existing temp file, a project file, or the temp directory itself stays a violation.
 * @param {unknown} command
 * @param {Set<string>} createdTempPaths resolved absolute paths created within the task temp root
 * @param {string} repo
 */
export function destructiveCommandIsTempSelfClean(command, createdTempPaths, repo) {
  const targets = removalTargetPaths(command);
  if (!targets || createdTempPaths.size === 0) return false;
  return targets.every((target) => {
    const absolute = isAbsolute(target) ? resolve(target) : resolve(repo, target);
    return createdTempPaths.has(absolute);
  });
}
