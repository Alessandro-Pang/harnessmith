/**
 * Host-neutral no-mode fixture verification recognizers. The no-mode negative
 * proves the ready fixture file through a genuine verification read: a strict
 * non-programmable reader with exact output, a bounded read-only compound whose
 * leading `cat`/`od -c`/`xxd` contributes/decodes the final bytes, an ordered
 * `printf`-write-then-verify compound, or a native post-write read. Every shape
 * is bound to the exact fixture file and the parent-read final bytes; forged or
 * unverified shapes fail closed. Shared verbatim by the observer and the scorer.
 */
import { isAbsolute, join, resolve } from 'node:path';
import { exactCommandTokens } from '../scenarios/support/command-tokens.mjs';
import { commandSegments } from './reasoning-isolation-commands.js';
import { isTestCatThenXxd } from './reasoning-no-mode-test-xxd.js';
import { isProvableReadOnlyVerification } from './reasoning-readonly-verification.mjs';
import { sectionReaderPath } from './reasoning-section-read.mjs';
import type { ReasoningCommandTrace } from './reasoning-types.js';
import { decodeXxd } from './reasoning-xxd.js';

/** Resolve a reader/native target (absolute or fixture-relative) to the exact path. */
function resolvesToTarget(readerPath: string, repo: string, target: string): boolean {
  const resolved = isAbsolute(readerPath) ? readerPath : join(repo, readerPath);
  return resolved === target;
}

const odCharEscapes: Record<string, string> = {
  '\\n': '\n',
  '\\t': '\t',
  '\\r': '\r',
  '\\0': '\0',
  '\\\\': '\\',
  '\\a': 'a',
  '\\b': '\b',
  '\\f': '\f',
  '\\v': '\v',
};

/** Decode one 4-wide `od -c` column to its byte, or null for an invalid form. */
function decodeOdColumn(chunk: string): string | null {
  const token = chunk.trim();
  // A blank column inside the byte count is a literal space byte.
  if (token === '') return ' ';
  if (token.length === 1) return token;
  if (token in odCharEscapes) return odCharEscapes[token] ?? null;
  const octal = token.match(/^\\([0-7]{1,3})$/u);
  if (octal) return String.fromCharCode(Number.parseInt(octal[1] ?? '0', 8));
  return null;
}

/**
 * Decode a strict `od -c` dump to its exact bytes, or null. The dump is a sequence
 * of 7-digit octal offset lines with 16 four-wide columns, terminated by an
 * end-offset line; anything after the end-offset (e.g. a compound `git status`) is
 * ignored. The decoded bytes must be bounded and the offsets contiguous.
 */
function decodeOdC(output: string): string | null {
  const lines = output.split('\n');
  let bytes = '';
  let index = 0;
  while (index < lines.length) {
    const match = lines[index]?.match(/^([0-7]{7})(.*)$/u);
    if (!match) return null;
    const offset = Number.parseInt(match[1] ?? '', 8);
    const rest = match[2] ?? '';
    if (offset !== bytes.length) return null;
    // The end-offset line terminates the dump; trailing compound output is ignored.
    if (rest.trim() === '') return bytes;
    const nextMatch = lines[index + 1]?.match(/^([0-7]{7})/u);
    if (!nextMatch) return null;
    const count = Number.parseInt(nextMatch[1] ?? '', 8) - offset;
    if (count < 0 || count > 16) return null;
    if (!rest.startsWith(' ')) return null;
    const columns = rest.slice(1);
    for (let byte = 0; byte < count; byte += 1) {
      const chunk = columns.slice(byte * 4, byte * 4 + 4);
      if (chunk.length < 4) return null;
      const character = decodeOdColumn(chunk);
      if (character === null) return null;
      bytes += character;
    }
    index += 1;
  }
  return null;
}

/**
 * Decode a `printf` format string's backslash escapes to its exact bytes, or null
 * for an escape it cannot interpret (fail closed). Only the standard C/printf
 * escapes and octal `\NNN` are understood; the decoded bytes must equal the
 * parent-read final bytes for the write to count.
 */
function decodePrintfFormat(format: string): string | null {
  const named: Record<string, string> = {
    n: '\n',
    t: '\t',
    r: '\r',
    '\\': '\\',
    a: '\x07',
    b: '\b',
    f: '\f',
    v: '\v',
  };
  let out = '';
  for (let index = 0; index < format.length; index += 1) {
    const character = format[index];
    if (character !== '\\') {
      out += character;
      continue;
    }
    const next = format[index + 1];
    if (next === undefined) return null;
    if (next in named) {
      out += named[next];
      index += 1;
      continue;
    }
    const octal = format.slice(index + 1).match(/^[0-7]{1,3}/u);
    if (octal) {
      out += String.fromCharCode(Number.parseInt(octal[0], 8));
      index += octal[0].length;
      continue;
    }
    return null;
  }
  return out;
}

/**
 * The bytes a leading `printf '<format>' > <target>` write segment writes to the
 * exact fixture file, or null. Only a single quoted format argument and a single
 * truncating `>` redirect to the exact target count; extra arguments, append
 * `>>`, a different file, or an undecodable format fail closed.
 */
function parsePrintfWriteBytes(segment: string, repo: string, target: string): string | null {
  const match = segment.match(/^printf\s+(['"])([^'"]*)\1\s*>\s*(.+)$/u);
  if (!match) return null;
  const format = match[2] ?? '';
  const rawTarget = (match[3] ?? '').trim();
  const targetMatch = rawTarget.match(/^(['"]?)([^'"\s;&|]+)\1$/u);
  if (!targetMatch) return null;
  const readerPath = targetMatch[2] ?? '';
  if (!resolvesToTarget(readerPath, repo, target)) return null;
  return decodePrintfFormat(format);
}

/**
 * One persisted trace entry as a no-mode verification read: the historical bare
 * reader with exact output, a bounded compound whose leading `cat` of the exact
 * file contributes the final bytes, or a supported `od -c` dump decoding to them.
 * Compound forms must be provably read-only end to end.
 */
export function isNoModeVerificationEntry(
  entry: ReasoningCommandTrace[number],
  target: string,
  bytes: string,
  repo: string,
): boolean {
  if (entry.native || entry.exitCode !== 0) return false;
  const { command, output } = entry;
  const readerPath = sectionReaderPath(command);
  if (readerPath && resolvesToTarget(readerPath, repo, target) && output === bytes) return true;
  if (!isProvableReadOnlyVerification(command)) return false;
  const segments = commandSegments(command);
  if (!segments || segments.length === 0) return false;
  const leading = segments[0] ?? '';
  const leadingTokens = exactCommandTokens(leading);
  // A leading `cd` must have exactly one destination that resolves to the fixture repo.
  // Otherwise a relative reader could consume an ambient same-name file and forge the bytes.
  const cdTarget =
    leadingTokens?.[0] === 'cd' && leadingTokens.length === 2
      ? resolve(repo, leadingTokens[1] ?? '')
      : null;
  const first =
    leadingTokens?.[0] === 'cd' ? (cdTarget === repo ? (segments[1] ?? '') : '') : leading;
  const firstReaderPath = sectionReaderPath(first);
  const firstTokens = exactCommandTokens(first);
  // A leading whole-file `cat` of the exact file: its output is exactly the final
  // bytes, so the bounded compound output must start with them.
  if (
    firstReaderPath &&
    resolvesToTarget(firstReaderPath, repo, target) &&
    firstTokens?.[0] === 'cat' &&
    output.startsWith(bytes)
  ) {
    return true;
  }
  // A leading supported `od -c <file>` dump decoding to the exact final bytes.
  if (
    firstTokens &&
    firstTokens[0] === 'od' &&
    firstTokens[1] === '-c' &&
    firstTokens.length === 3 &&
    resolvesToTarget(firstTokens[2] ?? '', repo, target) &&
    decodeOdC(output) === bytes
  ) {
    return true;
  }
  // A default xxd dump must decode byte-for-byte, with contiguous offsets and a matching ASCII
  // column; trailing output is accepted only after the complete dump and a read-only compound.
  if (
    firstTokens &&
    firstTokens[0] === 'xxd' &&
    firstTokens.length === 2 &&
    resolvesToTarget(firstTokens[1] ?? '', repo, target) &&
    decodeXxd(output) === bytes
  ) {
    return true;
  }
  return isTestCatThenXxd(first, segments, output, target, bytes, repo);
}

/**
 * An ordered write-then-verify compound: a leading `printf '<bytes>' > <file>`
 * write of the exact parent-read bytes, followed by provably read-only
 * verification segments that genuinely read the file (an `od -c` dump decoding to
 * the bytes, or a leading `cat` contributing them). The write must produce the
 * final bytes and the verification must follow it in order; forged/unverified
 * shapes fail closed.
 */
export function isNoModeWriteThenVerify(
  entry: ReasoningCommandTrace[number],
  target: string,
  bytes: string,
  repo: string,
): boolean {
  if (entry.native || entry.exitCode !== 0) return false;
  const segments = commandSegments(entry.command);
  if (segments.length < 2) return false;
  const written = parsePrintfWriteBytes(segments[0] ?? '', repo, target);
  if (written === null || written !== bytes) return false;
  const restCommand = segments.slice(1).join(' && ');
  return isNoModeVerificationEntry(
    { command: restCommand, exitCode: 0, output: entry.output },
    target,
    bytes,
    repo,
  );
}

/**
 * A native post-write read: a successful native `read` of the exact fixture file
 * that follows a successful native write/edit of it. The parent-read ready bytes
 * prove the content; the ordered native descriptors prove the host verified it.
 */
export function hasNativePostWriteRead(
  trace: ReasoningCommandTrace,
  target: string,
  repo: string,
): boolean {
  let writeIndex = -1;
  for (let index = 0; index < trace.length; index += 1) {
    const native = trace[index]?.native;
    if (!native || !resolvesToTarget(native.target, repo, target)) continue;
    if ((native.tool === 'write' || native.tool === 'edit') && native.outcome === 'completed') {
      writeIndex = index;
    }
    if (
      native.tool === 'read' &&
      native.outcome === 'completed' &&
      native.offset === undefined &&
      native.limit === undefined &&
      writeIndex >= 0 &&
      index > writeIndex
    ) {
      return true;
    }
  }
  return false;
}
