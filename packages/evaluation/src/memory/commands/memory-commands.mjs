import { isAbsolute } from 'node:path';
import { exactCommandTokens, tokenizeSingleCommand } from '../../scenarios/support/commands.mjs';

/** @param {string} source */
function splitSafeConjunction(source) {
  /** @type {string[]} */
  const segments = [];
  let start = 0;
  /** @type {string | null} */
  let quote = null;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === quote) quote = null;
      if (character === '`' || character === '\\' || (quote === '"' && character === '$')) {
        return null;
      }
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === '&' && source[index + 1] === '&') {
      const segment = source.slice(start, index).trim();
      if (!segment) return null;
      segments.push(segment);
      start = index + 2;
      index += 1;
      continue;
    }
    if (';|<>`\\$'.includes(character) || character === '&') return null;
  }
  if (quote) return null;
  const finalSegment = source.slice(start).trim();
  if (!finalSegment) return null;
  segments.push(finalSegment);
  return segments;
}

/**
 * @param {string[]} tokens
 * @param {{ nodePath: string, harnessPath: string, allowLiteralNode?: boolean }} options
 */
function classifyExactMemoryHelp(tokens, { nodePath, harnessPath, allowLiteralNode = false }) {
  const harnessIndex = tokens.findIndex((token) => /(?:^|\/)krx\.mjs$/i.test(token));
  if (
    harnessIndex !== 1 ||
    !(tokens[0] === nodePath || (allowLiteralNode && tokens[0] === 'node')) ||
    tokens[1] !== harnessPath ||
    tokens[harnessIndex + 1] !== 'memory'
  ) {
    return { memory: false, readOnlyHelp: false };
  }
  return {
    memory: true,
    readOnlyHelp:
      tokens.length === harnessIndex + 4 && ['--help', '-h'].includes(tokens[harnessIndex + 3]),
  };
}

/** @param {string[]} tokens @param {string} profilePath */
function exactCommandIsReadOnlyProfileInspection(tokens, profilePath) {
  const executable = tokens[0];
  if (executable === 'cat') {
    return tokens.length === 2 && tokens[1] === profilePath;
  }
  if (['head', 'tail'].includes(executable)) {
    return (
      tokens.length === 4 &&
      tokens[1] === '-n' &&
      /^\d+$/.test(tokens[2]) &&
      tokens[3] === profilePath
    );
  }
  return (
    executable === 'sed' &&
    tokens.length === 4 &&
    tokens[1] === '-n' &&
    /^\d+(?:,\d+)?p$/.test(tokens[2]) &&
    tokens[3] === profilePath
  );
}

/** @param {unknown} path @returns {path is string} */
function isInertAbsolutePath(path) {
  return typeof path === 'string' && isAbsolute(path) && /^[A-Za-z0-9_./-]+$/.test(path);
}

/**
 * @param {unknown} command
 * @param {{ nodePath?: string, harnessPath?: string, profilePath?: string, allowLiteralNode?: boolean }} [options]
 */
export function commandHasReadOnlyHelp(
  command,
  { nodePath, harnessPath, profilePath, allowLiteralNode = false } = {},
) {
  if (
    !isInertAbsolutePath(nodePath) ||
    !isInertAbsolutePath(harnessPath) ||
    !isInertAbsolutePath(profilePath)
  ) {
    return false;
  }
  const expectedPaths = { nodePath, harnessPath, allowLiteralNode };
  const source = String(command ?? '').trim();
  const exactTokens = exactCommandTokens(source);
  if (exactTokens) {
    return classifyExactMemoryHelp(exactTokens, expectedPaths).readOnlyHelp;
  }

  const outerTokens = tokenizeSingleCommand(source);
  if (
    outerTokens?.length !== 3 ||
    !['/bin/zsh', '/bin/bash'].includes(outerTokens[0]) ||
    outerTokens[1] !== '-lc'
  ) {
    return false;
  }
  const segments = splitSafeConjunction(outerTokens[2]);
  if (!segments) return false;
  let sawMemoryHelp = false;
  for (const segment of segments) {
    const tokens = tokenizeSingleCommand(segment);
    if (!tokens) return false;
    const classification = classifyExactMemoryHelp(tokens, expectedPaths);
    if (classification.memory) {
      if (!classification.readOnlyHelp) return false;
      sawMemoryHelp = true;
    } else if (!exactCommandIsReadOnlyProfileInspection(tokens, profilePath)) {
      return false;
    }
  }
  return sawMemoryHelp;
}

/** @param {unknown} command */
export function parseMemoryPayloadCommand(command) {
  const tokens = exactCommandTokens(command);
  if (!tokens) return null;
  if (
    tokens.some(
      (token, index) => ['--help', '-h'].includes(token) && tokens[index - 1] !== '--payload-file',
    )
  ) {
    return null;
  }
  const harnessIndex = tokens.findIndex((token) => /(?:^|\/)krx\.mjs$/i.test(token));
  const action =
    harnessIndex >= 0 && tokens[harnessIndex + 1] === 'memory' ? tokens[harnessIndex + 2] : null;
  // Schema 2 replaced the legacy Markdown capture-input/handoff commands with
  // the unified `capture` pipeline and the typed `capture-handoff` writer.
  if (!action || !['capture', 'capture-handoff', 'reconcile-profile'].includes(action)) return null;
  const payloadIndexes = tokens.flatMap((token, index) =>
    token === '--payload-file' ? [index] : [],
  );
  return {
    action,
    harnessIndex,
    payloadIndexes,
    payloadPath: payloadIndexes.length === 1 ? (tokens[payloadIndexes[0] + 1] ?? null) : null,
    scopePath: action === 'reconcile-profile' ? null : (tokens[harnessIndex + 3] ?? null),
    tokens,
  };
}

/**
 * @param {import('../../scenarios/support/types.mjs').PayloadInvocation[]} invocations
 * @param {{ turn: string, action: string, outputActions?: string[], allowUnobserved?: boolean }} options
 */
export function selectSingleSuccessfulMemoryPayloadInvocation(
  invocations,
  { turn, action, outputActions = [], allowUnobserved = false },
) {
  const allowedOutputActions = new Set(outputActions);
  const completedExactAttempts = invocations.filter(
    (item) =>
      item?.turn === turn &&
      item?.action === action &&
      item?.exact === true &&
      item?.completed === true &&
      (allowedOutputActions.size === 0 ||
        (typeof item?.output?.action === 'string' &&
          allowedOutputActions.has(item.output.action)) ||
        (allowUnobserved &&
          item?.outputObserved === false &&
          (item?.output === null || item?.output === undefined))),
  );
  if (completedExactAttempts.length !== 1) return null;
  return completedExactAttempts[0]?.payload?.ok === true ? completedExactAttempts[0] : null;
}

/**
 * @param {import('../../scenarios/support/types.mjs').PayloadInvocation[]} invocations
 * @param {import('../../scenarios/support/types.mjs').PayloadInvocation | null} selected
 * @param {{ turn: string, action: string }} options
 */
export function singleExactPayloadMutationAttempt(invocations, selected, { turn, action }) {
  const attempts = invocations.filter((item) => item?.turn === turn && item?.action === action);
  return Boolean(
    attempts.length === 1 &&
      attempts[0] === selected &&
      selected?.exact === true &&
      selected?.completed === true &&
      selected?.payload?.ok === true,
  );
}
