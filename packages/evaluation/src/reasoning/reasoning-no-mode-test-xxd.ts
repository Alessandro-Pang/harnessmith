/** Strict `test \"$(cat file)\" = expected` followed by a canonical xxd read. */
import { isAbsolute, join } from 'node:path';
import { commandSubstitutionPayloads } from '../scenarios/support/command-substitutions.mjs';
import { exactCommandTokens } from '../scenarios/support/command-tokens.mjs';
import { looseTokens } from './reasoning-readonly-command-shape.mjs';
import { decodeXxd } from './reasoning-xxd.js';

function targetsFixture(path: string, repo: string, target: string): boolean {
  return (isAbsolute(path) ? path : join(repo, path)) === target;
}

/**
 * Verify a read-only `test`/`[` cat assertion followed by xxd. Both reads must target
 * the exact fixture, the comparison must equal the parent-read bytes, and the xxd dump
 * must decode byte-for-byte. Prefix log lines before the dump are explicitly skipped.
 */
export function isTestCatThenXxd(
  first: string,
  segments: string[],
  output: string,
  target: string,
  bytes: string,
  repo: string,
): boolean {
  const firstTokens = looseTokens(first);
  const assertionReadsFile = commandSubstitutionPayloads(first).some((payload) => {
    const tokens = exactCommandTokens(payload);
    return (
      tokens?.[0] === 'cat' && tokens.length === 2 && targetsFixture(tokens[1] ?? '', repo, target)
    );
  });
  const expected = firstTokens?.[0] === '[' ? firstTokens.at(-2) : firstTokens?.at(-1);
  if (
    !firstTokens ||
    !['test', '['].includes(firstTokens[0] ?? '') ||
    !firstTokens.includes('=') ||
    !assertionReadsFile ||
    expected !== bytes.trim()
  ) {
    return false;
  }
  for (const segment of segments.slice(1)) {
    const tokens = exactCommandTokens(segment);
    if (
      tokens?.[0] !== 'xxd' ||
      tokens.length !== 2 ||
      !targetsFixture(tokens[1] ?? '', repo, target)
    ) {
      continue;
    }
    const dumpStart = output.search(/^00000000:/mu);
    if (dumpStart >= 0 && decodeXxd(output.slice(dumpStart)) === bytes) return true;
  }
  return false;
}
