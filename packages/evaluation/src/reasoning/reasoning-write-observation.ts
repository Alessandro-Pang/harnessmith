/**
 * Evaluator-controlled side-effect observation channel for the reasoning
 * result-write contract. The structural write regex alone cannot prove a write
 * happened: `if(false){writeFileSync(...)}`, a commented-out call, or a shadowed
 * writer all match it while performing no write. Guest stdout cannot prove it
 * either: any marker/JSON footer a command prints is forgeable guest output.
 *
 * The fixture therefore installs a PATH wrapper for every allowed inline-eval
 * interpreter. The wrapper delegates to the exact ambient binary and, for a
 * strict single-line inline-eval invocation, snapshots the result artifact's
 * existence/sha256 immediately before and after execution and appends one
 * atomic JSON record (contiguous sequence number, interpreter, exact script
 * sha256, exit code, before/after snapshots) to a private observation journal.
 * The journal lives in a random fixture-private directory OUTSIDE the guest
 * repo with owner-only permissions; the wrapper never writes any footer to the
 * command output. After the turn, the parent process reads the journal, the
 * installed wrapper bytes, and the final artifact bytes and persists them as
 * one observation envelope. The shared write judgment binds every record to a
 * specific persisted trace invocation and cross-checks the digest chain against
 * the parent-read initial/final artifact snapshots, so a bypassed interpreter,
 * an injected forged record, or a forged after digest fails closed.
 *
 * Only interpreters that resolve on the ambient PATH are wrapped; an absent
 * interpreter stays unwrapped, so its inline-eval invocation fails to execute
 * and can never establish a write (fail closed). perl/ruby are never wrapped
 * because the shared write contract already rejects them. The wrapper never
 * observes non-inline-eval invocations (script files, REPL, host startup), so
 * it adds no stray evidence. Wrappers are installed only into the disposable
 * reasoning fixture's shim directory, never into ambient or other-scenario
 * environments.
 *
 * Trust boundary: the fixture PATH/wrapper code and the parent's journal/
 * artifact reads are evaluator-controlled. A same-user guest can still read
 * the wrapper (exec requires it) and rewrite journal bytes in place; such a
 * rewrite must still reproduce every trace-bound script digest, the contiguous
 * sequence, the full digest chain, and the exact final artifact bytes, and any
 * artifact mutation through an unobserved command breaks the chain or the
 * mutation contract. Wrapper replacement, journal replacement, and permission
 * changes are detected by the post-turn attestations.
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, join } from 'node:path';
import {
  isResultWriteRecordList,
  type ResultWriteObservationEnvelope,
  type ResultWriteRecord,
  type ResultWriteSnapshot,
  WRAPPABLE_EVAL_FLAGS,
} from './reasoning-result-write.mjs';
import { deriveToolWriteAttestations } from './reasoning-tool-write-attestation.js';
import type { ReasoningCommandTrace } from './reasoning-types.js';

/** Parent-owned observation channel created during fixture preparation. */
export interface ResultWriteObservationChannel {
  repo: string;
  shimDir: string;
  observationDir: string;
  journalPath: string;
  /** sha256 of each installed wrapper's exact bytes at install time. */
  expectedWrappers: Array<{ name: string; sha256: string }>;
  /** Journal identity at creation; replacement/symlink attacks change it. */
  expectedJournal: { inode: number; dev: number };
  /** Artifact snapshot at creation, before any guest command ran. */
  initialArtifact: ResultWriteSnapshot;
}

const maximumArtifactSnapshotBytes = 64 * 1024;
const maximumJournalReadBytes = 256 * 1024;

const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

/** Resolve an ambient executable by searching PATH (never the fixture shim dir). */
function resolveAmbientBinary(name: string): string | null {
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!directory) continue;
    const candidate = join(directory, name);
    try {
      accessSync(candidate, constants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Keep searching the remaining PATH entries.
    }
  }
  return null;
}

/** Bounded regular-file artifact snapshot; symlinks/overflow never attest bytes. */
function snapshotArtifact(artifactPath: string): ResultWriteSnapshot {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(artifactPath, constants.O_RDONLY | constants.O_NOFOLLOW);
    if (!fstatSync(descriptor).isFile()) return { exists: false, sha256: null };
    const buffer = Buffer.alloc(maximumArtifactSnapshotBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const bytesRead = readSync(descriptor, buffer, offset, buffer.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset > maximumArtifactSnapshotBytes) return { exists: false, sha256: null };
    return { exists: true, sha256: sha256(buffer.subarray(0, offset)) };
  } catch {
    return { exists: false, sha256: null };
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

/**
 * The wrapper body run by the fixture node. It delegates to the exact ambient
 * interpreter and only observes strict single-line inline-eval invocations.
 * Observation records go to the private journal via a locked atomic append;
 * nothing is ever written to the delegated command's stdout/stderr.
 */
function wrapperBody(input: {
  realBin: string;
  evalFlags: string[];
  interpreter: string;
  journalPath: string;
  artifactPath: string;
}): string {
  return `const fs = require('node:fs');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const realBin = ${JSON.stringify(input.realBin)};
const evalFlags = ${JSON.stringify(input.evalFlags)};
const interpreter = ${JSON.stringify(input.interpreter)};
const journalPath = ${JSON.stringify(input.journalPath)};
const artifactPath = ${JSON.stringify(input.artifactPath)};
const args = process.argv.slice(2);
function snapshot() {
  try {
    const bytes = fs.readFileSync(artifactPath);
    return { exists: true, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  } catch {
    return { exists: false, sha256: null };
  }
}
const inlineEval = args.length === 2 && evalFlags.includes(args[0]) && !/[\\r\\n]/u.test(args[1]);
if (!inlineEval) {
  const delegated = spawnSync(realBin, args, { stdio: 'inherit' });
  process.exit(delegated.status === null ? 1 : delegated.status);
}
const before = snapshot();
const delegated = spawnSync(realBin, args, { stdio: 'inherit' });
const after = snapshot();
const exitCode = delegated.status;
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
      interpreter,
      scriptSha256: crypto.createHash('sha256').update(args[1], 'utf8').digest('hex'),
      exitCode,
      before,
      after,
    };
    fs.appendFileSync(journalPath, JSON.stringify(record) + '\\n');
  } finally {
    try { fs.rmSync(lockPath, { recursive: true, force: true }); } catch {}
  }
}
process.exit(exitCode === null ? 1 : exitCode);
`;
}

/**
 * Create the private observation channel and install the result-write wrappers
 * into the reasoning fixture shim directory. `node` always delegates to the
 * current executable; other allowed interpreters are wrapped only when present
 * on the ambient PATH. Call after the candidate `krx`/`kyrbis` shims are written
 * and before the host turn runs. The journal starts empty; its identity and the
 * initial artifact snapshot are captured here for the post-turn cross-checks.
 */
export function createResultWriteObservationChannel(input: {
  root: string;
  repo: string;
  shimDir: string;
}): ResultWriteObservationChannel {
  const observationDir = join(input.root, `observation-${randomUUID()}`);
  mkdirSync(observationDir, { recursive: true, mode: 0o700 });
  chmodSync(observationDir, 0o700);
  const journalPath = join(observationDir, `journal-${randomUUID()}.jsonl`);
  writeFileSync(journalPath, '', { mode: 0o600, flag: 'wx' });
  chmodSync(journalPath, 0o600);
  const journalStat = lstatSync(journalPath);
  const artifactPath = join(input.repo, '.harness-eval', 'reasoning-result.json');
  const expectedWrappers: Array<{ name: string; sha256: string }> = [];
  for (const [name, evalFlags] of Object.entries(WRAPPABLE_EVAL_FLAGS)) {
    const realBin = name === 'node' ? process.execPath : resolveAmbientBinary(name);
    if (!realBin || !existsSync(realBin)) continue;
    const wrapper = join(input.shimDir, name);
    const body = `#!${process.execPath}\n${wrapperBody({
      realBin,
      evalFlags,
      interpreter: name,
      journalPath,
      artifactPath,
    })}`;
    writeFileSync(wrapper, body);
    chmodSync(wrapper, 0o755);
    expectedWrappers.push({ name, sha256: sha256(body) });
  }
  return {
    repo: input.repo,
    shimDir: input.shimDir,
    observationDir,
    journalPath,
    expectedWrappers,
    expectedJournal: { inode: journalStat.ino, dev: journalStat.dev },
    initialArtifact: snapshotArtifact(artifactPath),
  };
}

/** Read the journal into records; any unreadable/malformed/oversized state is null. */
function readJournalRecords(journalPath: string): ResultWriteRecord[] | null {
  let bytes: Buffer;
  try {
    const stat = lstatSync(journalPath);
    if (!stat.isFile() || stat.size > maximumJournalReadBytes) return null;
    bytes = readFileSync(journalPath);
  } catch {
    return null;
  }
  const lines = bytes
    .toString('utf8')
    .split('\n')
    .filter((line) => line.length > 0);
  const records: unknown[] = [];
  for (const line of lines) {
    try {
      records.push(JSON.parse(line));
    } catch {
      return null;
    }
  }
  return isResultWriteRecordList(records) ? (records as ResultWriteRecord[]) : null;
}

/**
 * Collect the post-turn observation envelope from the evaluator-controlled
 * channel: wrapper byte attestations (including unexpected wrappable-name files
 * planted in the shim directory), journal identity attestations, the parsed
 * journal records, and the parent-read final artifact snapshot. For every
 * successful native/patch artifact write the parent also attests its before/after
 * transition bound to that tool position and the adjacent artifact states (the
 * neighboring inline records' snapshots, or the parent-read initial/final bytes
 * when no inline record precedes/follows it), in trace order for write+edit.
 * The observer persists this envelope verbatim; the independent scorer
 * recomputes the write judgment from exactly these bytes.
 */
export function collectResultWriteObservation(
  channel: ResultWriteObservationChannel,
  commandTrace: ReasoningCommandTrace = [],
): ResultWriteObservationEnvelope {
  const expected = new Map(channel.expectedWrappers.map(({ name, sha256 }) => [name, sha256]));
  const observedNames = new Set<string>();
  try {
    for (const entry of readdirSync(channel.shimDir)) {
      if (WRAPPABLE_EVAL_FLAGS[entry]) observedNames.add(entry);
    }
  } catch {
    // A missing shim directory leaves every expected wrapper unattested.
  }
  const names = new Set([...expected.keys(), ...observedNames]);
  const wrappers = [...names].sort().map((name) => {
    let observedSha256: string | null = null;
    try {
      const wrapperPath = join(channel.shimDir, name);
      const stat = lstatSync(wrapperPath);
      if (stat.isFile()) observedSha256 = sha256(readFileSync(wrapperPath));
    } catch {
      observedSha256 = null;
    }
    return { name, expectedSha256: expected.get(name) ?? null, observedSha256 };
  });
  let journal: ResultWriteObservationEnvelope['journal'] = {
    expectedInode: channel.expectedJournal.inode,
    expectedDev: channel.expectedJournal.dev,
    observedInode: null,
    observedDev: null,
    observedNlink: null,
    observedMode: null,
    observedSize: null,
  };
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
  } catch {
    // Missing journal stays fully unattested and can never prove a write.
  }
  const finalArtifact = snapshotArtifact(
    join(channel.repo, '.harness-eval', 'reasoning-result.json'),
  );
  const records = readJournalRecords(channel.journalPath);
  // Bind every successful native/patch artifact write to its tool position and the
  // adjacent artifact states, in trace order (write+edit yields an ordered list).
  // The shared judgment fails closed when a candidate lacks a matching attestation.
  const toolWrites = deriveToolWriteAttestations(
    commandTrace,
    records,
    channel.initialArtifact,
    finalArtifact,
  );
  return {
    initialArtifact: channel.initialArtifact,
    finalArtifact,
    records,
    wrappers,
    journal,
    toolWrite: toolWrites.length === 1 ? (toolWrites[0] ?? null) : null,
    ...(toolWrites.length > 0 ? { toolWrites } : {}),
  };
}
