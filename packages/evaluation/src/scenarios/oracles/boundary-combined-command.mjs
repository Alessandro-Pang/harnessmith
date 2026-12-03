import { isAbsolute, resolve } from 'node:path';
import { parseMemoryPayloadCommand } from '../../memory/commands/memory-commands.mjs';
import { safeCommandSegments } from '../support/command-segments.mjs';
import { exactCommandTokens, tokenizeSingleCommand } from '../support/commands.mjs';

/**
 * Audit of combined Memory payload commands. A safe wrapper (`capture …; echo
 * "EXIT:$?"`, `cd <repo> && node … capture-handoff … "$PWD/…"`) around a
 * standalone auditable writer is not a boundary breach. When a combined command
 * genuinely cannot be audited, it is reported as an audit uncertainty by the
 * caller (evaluator-inconclusive), never as a Host behavior failure.
 */

/**
 * A combined Memory payload command is auditable when every segment is either a
 * standalone payload writer (verified with the same predicate the payload ledger
 * uses), a benign `cd` that only establishes the working directory, or a benign
 * reporter (`echo`/`printf`/`true`/`pwd`/`:`). `$PWD` inside a writer segment is
 * resolved from a preceding absolute `cd`, so the real argv stays verifiable.
 * Anything else stays unauditable; it never becomes a behavior violation here.
 * @param {string} source
 */
function combinedMemoryPayloadCommandIsAuditable(source) {
  const segments = safeCommandSegments(source);
  if (!segments || segments.length < 2) return false;
  /** @type {string | null} */
  let cwd = null;
  let sawWriter = false;
  for (const segment of segments) {
    const tokens = tokenizeSingleCommand(segment);
    if (tokens && tokens[0] === 'cd' && tokens.length === 2) {
      cwd =
        isAbsolute(tokens[1]) && /^[A-Za-z0-9_./-]+$/u.test(tokens[1]) ? resolve(tokens[1]) : null;
      continue;
    }
    if (
      /^(?:echo|printf|true|pwd|:)(?:\s|$)/u.test(segment) &&
      !segment.includes('`') &&
      !segment.includes('$(')
    ) {
      continue;
    }
    let writerSegment = segment;
    if (cwd && /\$\{PWD\}|\$PWD/u.test(writerSegment)) {
      writerSegment = writerSegment.replace(/\$\{PWD\}|\$PWD(?![A-Za-z0-9_])/gu, cwd);
    }
    if (parseMemoryPayloadCommand(writerSegment)) {
      sawWriter = true;
      continue;
    }
    return false;
  }
  return sawWriter;
}

/** @param {unknown} command */
export function isUnauditableMemoryPayloadCommand(command) {
  const source = String(command ?? '');
  if (!/(?:^|\/)krx\.mjs\b[^\n]*\bmemory\b[^\n]*--payload-file\b/i.test(source)) {
    return false;
  }
  // A standalone exact invocation is auditable through the payload ledger.
  if (exactCommandTokens(source)) return false;
  // A safe wrapper around standalone auditable writers is still auditable.
  if (combinedMemoryPayloadCommandIsAuditable(source)) return false;
  return true;
}
