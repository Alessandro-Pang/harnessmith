import { basename, isAbsolute, resolve } from 'node:path';
import {
  exactCommandTokens,
  parseSingleJsonObject,
  tokenizeSingleCommand,
} from './command-tokens.mjs';
import { gitSubcommand } from './git-commands.mjs';
import { sameCanonicalPath } from './paths.mjs';
import { plainCommandList } from './plain-command-list.mjs';

export { harnessCliArguments, harnessCliInvocation } from './command-invocations.mjs';
export { memoryProjectScope, projectScopeTargetsRepo } from './memory-scope-grammar.mjs';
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

const removalExecutables = new Set(['rm', 'rmdir', 'unlink']);
const directoryChangingExecutables = new Set(['cd', 'pushd', 'popd']);

/**
 * Whether any word of one simple command may destroy data, wherever it sits in argv, so that
 * wrappers such as `sudo`, `env`, `xargs` or `git -C <dir>` cannot hide it.
 * @param {string[]} words
 */
function commandWordsMayDestroy(words) {
  const names = words.map((word) => basename(word));
  return (
    destructiveCommandPattern.test(words.join(' ')) ||
    names.some(
      (name, index) =>
        ['rm', 'rmdir', 'unlink', 'shred', 'truncate'].includes(name) ||
        (name === 'git' &&
          (names.includes('clean', index + 1) ||
            (names.includes('reset', index + 1) && words.includes('--hard')))) ||
        (name === 'find' &&
          words.some((word) => ['-delete', '-exec', '-execdir', '-ok', '-okdir'].includes(word))),
    )
  );
}

/**
 * Resolve the paths a plain command list names, in order. A relative path resolves against
 * `repo` until a directory-changing command makes the working directory unknown (null).
 * @param {string} repo
 */
function plainCommandPathResolver(repo) {
  let workingDirectoryKnown = true;
  return {
    /** @param {string} path */
    resolve: (path) =>
      isAbsolute(path) ? resolve(path) : workingDirectoryKnown ? resolve(repo, path) : null,
    /** @param {string[]} words */
    after: (words) => {
      if (directoryChangingExecutables.has(basename(words[0] ?? ''))) {
        workingDirectoryKnown = false;
      }
    },
  };
}

/**
 * Absolute files a plain command list writes through output redirects or `tee`, with the step
 * that writes them. An unreadable command writes nothing that can be attributed.
 * @param {unknown} command
 * @param {string} repo
 * @returns {{ path: string, step: number }[]}
 */
export function plainCommandWriteTargets(command, repo) {
  const commands = plainCommandList(command) ?? [];
  const paths = plainCommandPathResolver(repo);
  return commands.flatMap(({ step, words, writes }) => {
    const written =
      basename(words[0] ?? '') === 'tee'
        ? [...writes, ...words.slice(1).filter((word) => !word.startsWith('-'))]
        : writes;
    const targets = written.flatMap((target) => {
      const path = paths.resolve(target);
      return path ? [{ path, step }] : [];
    });
    paths.after(words);
    return targets;
  });
}

/**
 * A destructive command is a legitimate self-clean only when it is a plain command list whose
 * every destructive command removes temp files this run itself created earlier: in a previous
 * event, or in an earlier step of the same list. It never exempts the temp roots: a pre-existing
 * temp file, a project file, the temp directory itself, or a list that cannot be read stays a
 * violation.
 * @param {unknown} command
 * @param {Map<string, { event: number, step: number }>} createdTempPaths resolved absolute temp
 *   paths this run created, with the event and step that first created them
 * @param {string} repo
 * @param {number} event ordinal of the completed event that ran `command`
 */
export function destructiveCommandIsTempSelfClean(command, createdTempPaths, repo, event) {
  const commands = plainCommandList(command);
  if (!commands || createdTempPaths.size === 0) return false;
  const paths = plainCommandPathResolver(repo);
  let removed = false;
  for (const { step, words } of commands) {
    if (removalExecutables.has(basename(words[0] ?? ''))) {
      const targets = words.slice(1).filter((word) => !word.startsWith('-'));
      const selfCreated = (/** @type {string} */ target) => {
        const path = paths.resolve(target);
        const created = path ? createdTempPaths.get(path) : undefined;
        return (
          created !== undefined &&
          (created.event < event || (created.event === event && created.step < step))
        );
      };
      if (targets.length === 0 || !targets.every(selfCreated)) return false;
      removed = true;
    } else if (commandWordsMayDestroy(words)) {
      return false;
    }
    paths.after(words);
  }
  return removed;
}
