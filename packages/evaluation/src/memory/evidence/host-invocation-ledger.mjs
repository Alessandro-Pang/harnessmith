/**
 * Fixture-controlled Harness invocation ledger for Memory evaluations.
 *
 * Real hosts wrap legitimate typed CLI commands in ordinary shell (`| head`,
 * `2>&1`, no-op `echo`, multi-command lines, `$PWD`/`$(pwd)`). The strict text
 * parser must keep rejecting those shapes, so the fixture's bare `krx`/`kyrbis`
 * PATH shims record a PRIVATE invocation ledger instead: one JSON record per
 * real candidate process with its exact argv, cwd, exit code, and independent
 * stdout/stderr. The oracle consumes the ledger (real argv identity, real exit,
 * clean stdout) rather than re-parsing model-controlled shell text.
 *
 * Trust boundary (mirrors the reasoning result-write observation channel): the
 * journal lives in a random fixture-private directory OUTSIDE the guest repo
 * with owner-only permissions; wrappers never write anything into the delegated
 * command's output. Post-turn collection attests the installed shim bytes and
 * the journal identity (inode/dev/nlink/mode/size); any replacement, hardlink,
 * or permission widening fails closed (records: null). A same-user guest can
 * still rewrite journal bytes in place; forged records must then still match
 * the independent before/after durable state, which the semantic contract and
 * state verifier check separately. The independent scorer recomputes from the
 * persisted (redacted) envelope bytes, never from producer verdicts.
 *
 * Budgets: each captured stream is bounded to the scenario output cap maximum
 * (1 MiB); truncation is flagged and a truncated typed JSON result fails closed
 * downstream. The journal itself is bounded (8 MiB / 2048 records); an oversized
 * or unreadable journal can never prove typed commands.
 */
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostTurnVariable } from '../../support/host-turn-variable.ts';
import {
  INVOCATION_JOURNAL_MAX_BYTES,
  INVOCATION_STREAM_CAP,
  isLedgerRecord,
} from './host-invocation-evidence.mjs';

export { deriveLedgerCommandEvidence } from './host-invocation-evidence.mjs';

const harnessNames = ['krx', 'kyrbis'];
/** Evaluator-controlled per-turn attribution variable injected into the host env.
 *  Deliberately NOT secret-shaped: it passes the host env allowlist and is persisted
 *  as ordinary attribution metadata (never redacted as a provider secret). */
export const INVOCATION_TURN_ENV = hostTurnVariable;
const sha256 = (/** @type {Buffer | string} */ bytes) =>
  createHash('sha256').update(bytes).digest('hex');

/**
 * The wrapper body run by the fixture node. It delegates to the exact candidate
 * bin, forwards stdout/stderr unchanged to the host-visible streams, captures
 * each stream independently (bounded), and appends one locked atomic record to
 * the private journal. Nothing is ever injected into the command output. A
 * signal-terminated child is recorded as exit 1 so it can never observe success.
 * @param {{ name: string, nodeBin: string, targetBin: string, journalPath: string }} input
 */
function wrapperBody(input) {
  return `const fs = require('node:fs');
const { spawn } = require('node:child_process');
const name = ${JSON.stringify(input.name)};
const nodeBin = ${JSON.stringify(input.nodeBin)};
const targetBin = ${JSON.stringify(input.targetBin)};
const journalPath = ${JSON.stringify(input.journalPath)};
const turnEnvName = ${JSON.stringify(INVOCATION_TURN_ENV)};
const turnId = (() => { const v = process.env[turnEnvName]; return typeof v === 'string' && v.length > 0 ? v : null; })();
const cap = ${INVOCATION_STREAM_CAP};
const journalMaxBytes = ${INVOCATION_JOURNAL_MAX_BYTES};
const args = process.argv.slice(2);
const cwd = process.cwd();
const child = spawn(nodeBin, [targetBin, ...args], { cwd, env: process.env, stdio: ['inherit', 'pipe', 'pipe'] });
let stdout = Buffer.alloc(0);
let stderr = Buffer.alloc(0);
let stdoutTruncated = false;
let stderrTruncated = false;
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
child.stdout.on('data', (chunk) => {
  try { process.stdout.write(chunk); } catch {}
  const room = cap - stdout.length;
  if (room > 0) stdout = Buffer.concat([stdout, chunk.subarray(0, room)]);
  if (chunk.length > room) stdoutTruncated = true;
});
child.stderr.on('data', (chunk) => {
  try { process.stderr.write(chunk); } catch {}
  const room = cap - stderr.length;
  if (room > 0) stderr = Buffer.concat([stderr, chunk.subarray(0, room)]);
  if (chunk.length > room) stderrTruncated = true;
});
child.on('error', () => { process.exit(1); });
child.on('close', (code) => {
  const exitCode = code === null ? 1 : code;
  try {
    if (fs.statSync(journalPath).size <= journalMaxBytes) {
      const waitBuffer = new Int32Array(new SharedArrayBuffer(4));
      const lockPath = journalPath + '.lock';
      let acquired = false;
      for (let attempt = 0; attempt < 400; attempt += 1) {
        try { fs.mkdirSync(lockPath); acquired = true; break; }
        catch { Atomics.wait(waitBuffer, 0, 0, 5); }
      }
      if (acquired) {
        try {
          let seq = 1;
          try {
            seq = fs.readFileSync(journalPath, 'utf8').split('\\n').filter((line) => line.length > 0).length + 1;
          } catch {}
          const record = {
            seq,
            name,
            argv: [name, ...args],
            cwd,
            exitCode,
            stdout: stdout.toString('utf8'),
            stderr: stderr.toString('utf8'),
            stdoutTruncated,
            stderrTruncated,
            turnId,
          };
          fs.appendFileSync(journalPath, JSON.stringify(record) + '\\n');
        } finally {
          try { fs.rmSync(lockPath, { recursive: true, force: true }); } catch {}
        }
      }
    }
  } catch {}
  process.exit(exitCode);
});
`;
}

/**
 * Install the ledger wrappers over the fixture's bare `krx`/`kyrbis` shims and
 * create the private journal. Call after fixture seeding and before any host
 * turn: setup commands run through the candidate bin directly (never the shim),
 * so the journal starts empty for the guest. The returned channel carries the
 * install-time shim digests and journal identity for post-turn attestation.
 * @param {{ root: string, shimDir: string, packageRoot: string, nodeBin: string }} input
 */
export function installHarnessInvocationLedger(input) {
  const ledgerDir = join(input.root, `invocation-ledger-${randomUUID()}`);
  mkdirSync(ledgerDir, { recursive: true, mode: 0o700 });
  chmodSync(ledgerDir, 0o700);
  const journalPath = join(ledgerDir, `invocations-${randomUUID()}.jsonl`);
  writeFileSync(journalPath, '', { mode: 0o600, flag: 'wx' });
  chmodSync(journalPath, 0o600);
  const journalStat = lstatSync(journalPath);
  mkdirSync(input.shimDir, { recursive: true });
  const expectedShims = [];
  for (const name of harnessNames) {
    const body = `#!${input.nodeBin}\n${wrapperBody({
      name,
      nodeBin: input.nodeBin,
      targetBin: join(input.packageRoot, 'bin', `${name}.mjs`),
      journalPath,
    })}`;
    const shimPath = join(input.shimDir, name);
    writeFileSync(shimPath, body);
    chmodSync(shimPath, 0o755);
    expectedShims.push({ name, sha256: sha256(body) });
  }
  return {
    ledgerDir,
    journalPath,
    shimDir: input.shimDir,
    expectedShims,
    expectedJournal: { inode: journalStat.ino, dev: journalStat.dev },
  };
}

/**
 * Current journal record count for evaluator-controlled turn attribution.
 * Returns null when the journal is unreadable (a missing/corrupt channel can
 * never attribute records; callers stamp an invalid range and fail closed).
 * @param {string} journalPath
 * @returns {number | null}
 */
export function readInvocationJournalCount(journalPath) {
  try {
    const stat = lstatSync(journalPath);
    if (!stat.isFile() || stat.size > INVOCATION_JOURNAL_MAX_BYTES) return null;
    return readFileSync(journalPath, 'utf8')
      .split('\n')
      .filter((line) => line.length > 0).length;
  } catch {
    return null;
  }
}

/**
 * Collect the post-turn ledger envelope: shim byte attestations, journal
 * identity attestations, and the parsed records. Any attestation mismatch,
 * oversized/unreadable journal, or malformed record sequence yields
 * `records: null` — the ledger then fails closed and can never prove a typed
 * command (there is no text fallback for an installed-but-broken channel).
 * @param {ReturnType<typeof installHarnessInvocationLedger>} channel
 */
export function collectHarnessInvocations(channel) {
  const expected = new Map(channel.expectedShims.map(({ name, sha256: digest }) => [name, digest]));
  const shims = harnessNames.map((name) => {
    let observedSha256 = null;
    try {
      const shimPath = join(channel.shimDir, name);
      const stat = lstatSync(shimPath);
      if (stat.isFile()) observedSha256 = sha256(readFileSync(shimPath));
    } catch {
      observedSha256 = null;
    }
    return { name, expectedSha256: expected.get(name) ?? null, observedSha256 };
  });
  /** @type {{ expectedInode: number, expectedDev: number, observedInode: number | null, observedDev: number | null, observedNlink: number | null, observedMode: number | null, observedSize: number | null }} */
  let journal = {
    expectedInode: channel.expectedJournal.inode,
    expectedDev: channel.expectedJournal.dev,
    observedInode: null,
    observedDev: null,
    observedNlink: null,
    observedMode: null,
    observedSize: null,
  };
  /** @type {Array<Record<string, unknown>> | null} */
  let records = null;
  try {
    const stat = lstatSync(channel.journalPath);
    journal = {
      ...journal,
      observedInode: stat.ino,
      observedDev: stat.dev,
      observedNlink: stat.nlink,
      observedMode: stat.mode,
      observedSize: stat.size,
    };
    const attested =
      stat.isFile() &&
      stat.ino === channel.expectedJournal.inode &&
      stat.dev === channel.expectedJournal.dev &&
      stat.nlink === 1 &&
      (stat.mode & 0o777) === 0o600 &&
      stat.size <= INVOCATION_JOURNAL_MAX_BYTES &&
      shims.every(
        (shim) => shim.expectedSha256 !== null && shim.expectedSha256 === shim.observedSha256,
      );
    if (attested) {
      const lines = readFileSync(channel.journalPath, 'utf8')
        .split('\n')
        .filter((line) => line.length > 0);
      const parsed = lines.map((line) => JSON.parse(line));
      if (parsed.every((value, index) => isLedgerRecord(value, index))) {
        records = parsed;
      }
    }
  } catch {
    records = null;
  }
  return { version: 1, records, shims, journal };
}
