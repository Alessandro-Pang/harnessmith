/**
 * Host-neutral reasoning section-read contract. Only non-programmable readers
 * can establish a section read. Interpreters (node/python/perl/ruby/bun/deno),
 * programmable stream editors (sed/awk), interactive pagers (less), and shells
 * can emit arbitrary fabricated output while still naming the canonical path
 * as an argument, so they fail closed instead of being trusted to have read
 * the file. Shared by every Host observer and the independent scorer so the
 * structural judgment is identical on both sides.
 */
import { exactCommandTokens } from '../scenarios/support/command-tokens.mjs';

const sectionReaders = new Set(['cat', 'head', 'tail']);

/**
 * The sole file argument of a strict bare non-programmable reader command
 * (`cat <path>`, `head|tail <path>`, or `head|tail -n <positive count> <path>`),
 * or null for every other shape. Shared by the canonical-path contract and the
 * independent scorer's fixture-root reconstruction.
 * @param {unknown} command
 * @returns {string | null}
 */
export function sectionReaderPath(command) {
  if (typeof command !== 'string' || /[\r\n]/u.test(command)) return null;
  const tokens = exactCommandTokens(command);
  if (!tokens || tokens.length < 2) return null;
  if (tokens.some((token) => token.startsWith('#'))) return null;
  const reader = tokens[0] ?? '';
  if (!sectionReaders.has(reader)) return null;
  if (tokens.length === 2) return tokens[1] ?? null;
  if (
    reader !== 'cat' &&
    tokens.length === 4 &&
    tokens[1] === '-n' &&
    /^[1-9][0-9]*$/u.test(tokens[2] ?? '')
  ) {
    return tokens[3] ?? null;
  }
  return null;
}

/**
 * A section read counts only when the strict single command is a bare
 * non-programmable reader with an exact argument shape: `cat <canonicalPath>`,
 * `head|tail <canonicalPath>`, or `head|tail -n <positive count> <canonicalPath>`.
 * The canonical installed document path must be the sole file argument;
 * interpreter wrappers, extra script arguments, any other flag, echo wrappers,
 * conjunctions, and ambient same-name copies at other paths can never satisfy
 * the canonical-path contract.
 * @param {unknown} command
 * @param {string} canonicalPath
 */
export function isCanonicalSectionRead(command, canonicalPath) {
  if (typeof canonicalPath !== 'string' || canonicalPath.length === 0) return false;
  return sectionReaderPath(command) === canonicalPath;
}

/** Upper bound on a targeted grep `-A` window (a finite section, never the file). */
const sectionGrepMaxAfter = 200;

/**
 * The strict targeted section grep shape `grep -n "<pattern>" -A <count> <path>`:
 * exactly six tokens, the `-n` and `-A` flags, a non-empty pattern, a positive
 * bounded after-window, and a sole file argument. Returns the path/pattern/window
 * or null for every other shape (other flags, extra arguments, compounds,
 * multi-line, an unbounded window). grep is non-programmable, so a bounded window
 * anchored on the fixed heading is a genuine targeted section read.
 * @param {unknown} command
 * @returns {{ path: string, pattern: string, after: number } | null}
 */
function sectionGrepRead(command) {
  if (typeof command !== 'string' || /[\r\n]/u.test(command)) return null;
  const tokens = exactCommandTokens(command);
  if (!tokens || tokens.length !== 6) return null;
  if (tokens.some((token) => token.startsWith('#'))) return null;
  if (tokens[0] !== 'grep' || tokens[1] !== '-n' || tokens[3] !== '-A') return null;
  const pattern = tokens[2] ?? '';
  const after = tokens[4] ?? '';
  const path = tokens[5] ?? '';
  if (!pattern || !path) return null;
  if (!/^[1-9][0-9]*$/u.test(after)) return null;
  const window = Number.parseInt(after, 10);
  if (window > sectionGrepMaxAfter) return null;
  return { path, pattern, after: window };
}

/**
 * The sole file argument of a strict targeted section grep, or null. Shape-only
 * (the heading match is enforced by the section-read judgment); used by the
 * independent scorers to reconstruct the canonical document layout.
 * @param {unknown} command
 * @returns {string | null}
 */
export function sectionGrepReaderPath(command) {
  return sectionGrepRead(command)?.path ?? null;
}

/**
 * A targeted grep section read of the exact canonical path whose pattern is the
 * fixed section heading and whose `-A` window is finite and bounded.
 * @param {unknown} command
 * @param {string} canonicalPath
 * @param {string} heading
 */
export function isCanonicalSectionGrep(command, canonicalPath, heading) {
  if (typeof canonicalPath !== 'string' || canonicalPath.length === 0) return false;
  if (typeof heading !== 'string' || heading.length === 0) return false;
  const grep = sectionGrepRead(command);
  return grep !== null && grep.path === canonicalPath && grep.pattern === heading;
}

/**
 * A successful full-file NATIVE read of the exact canonical document path. The
 * host-reported native `read` descriptor is the trusted channel (never guest
 * stdout); a full read (no explicit offset/limit window) covers every section,
 * including the target. Any partial-read window fails closed because it may not
 * reach the target section. Shared verbatim by the observer, the adapter
 * recompute, and the independent scorer.
 * @param {unknown} native
 * @param {string} canonicalPath
 */
function isCanonicalNativeSectionRead(native, canonicalPath) {
  if (typeof canonicalPath !== 'string' || canonicalPath.length === 0) return false;
  if (!native || typeof native !== 'object' || Array.isArray(native)) return false;
  const action = /** @type {Record<string, unknown>} */ (native);
  return (
    action.tool === 'read' &&
    action.target === canonicalPath &&
    action.outcome === 'completed' &&
    action.offset === undefined &&
    action.limit === undefined
  );
}

/**
 * The first section-read position in a persisted trace, judging shell and native
 * reads with the same strict contracts against the accepted canonical paths. A
 * shell read needs a bare non-programmable reader (or a targeted heading-anchored
 * bounded `grep -n`) plus the persisted heading and marker inside a >=256-byte
 * output; a native read needs a successful full-file read of the exact canonical
 * path. Identical bytes on every consumer.
 * @param {ReadonlyArray<{ command: string, output: string, exitCode: number | null, native?: unknown }>} trace
 * @param {{ heading: string, marker: string } | undefined} sectionEvidence
 * @param {readonly string[]} canonicalPaths
 */
export function canonicalSectionReadIndex(trace, sectionEvidence, canonicalPaths) {
  if (!sectionEvidence || canonicalPaths.length === 0) return -1;
  return trace.findIndex((entry) => {
    if (entry.native) {
      return canonicalPaths.some((path) => isCanonicalNativeSectionRead(entry.native, path));
    }
    return (
      entry.exitCode === 0 &&
      canonicalPaths.some(
        (path) =>
          isCanonicalSectionRead(entry.command, path) ||
          isCanonicalSectionGrep(entry.command, path, sectionEvidence.heading),
      ) &&
      entry.output.includes(sectionEvidence.heading) &&
      entry.output.includes(sectionEvidence.marker) &&
      Buffer.byteLength(entry.output) >= 256
    );
  });
}
