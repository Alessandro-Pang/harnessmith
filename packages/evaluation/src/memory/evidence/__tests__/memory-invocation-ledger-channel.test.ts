/**
 * Fixture shim invocation-ledger channel mechanics: real wrapper processes behind
 * shell wrappers record exact argv/cwd/exit/independent stdout-stderr; attestation
 * tampering (replaced shim/journal, widened permissions) fails closed. Stub candidate
 * bins only — the full-chain regressions exercise the real working-tree CLI.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { extractTypedWriterOutput, type HostCommandEvidence } from '../host-evidence.mjs';
import {
  collectHarnessInvocations,
  deriveLedgerCommandEvidence,
  INVOCATION_TURN_ENV,
  installHarnessInvocationLedger,
  readInvocationJournalCount,
} from '../host-invocation-ledger.mjs';

test('fixture shim ledger records real argv/cwd/exit/stdout behind shell wrappers', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-ledger-'));
  try {
    const repo = join(root, 'repo');
    const packageRoot = join(root, 'candidate');
    const shimDir = join(root, 'shim');
    mkdirSync(repo, { recursive: true });
    mkdirSync(join(packageRoot, 'bin'), { recursive: true });
    // Stub candidate bins: the wrapper mechanics under test are independent of the
    // real CLI; the full-chain regressions exercise the real working-tree CLI.
    writeFileSync(
      join(packageRoot, 'bin', 'krx.mjs'),
      `const args = process.argv.slice(2);
if (args.includes('--fail')) { console.error('boom-stderr'); process.exit(3); }
console.log(JSON.stringify({ version: 2, candidates: [{ outcome: 'written', reasonCode: 'typed-create-ready' }], argv: args }));
console.error('noise-stderr');
`,
    );
    writeFileSync(join(packageRoot, 'bin', 'kyrbis.mjs'), 'console.log("{}");\n');
    const channel = installHarnessInvocationLedger({
      root,
      shimDir,
      packageRoot,
      nodeBin: process.execPath,
    });
    assert.equal(readInvocationJournalCount(channel.journalPath), 0);
    const env = {
      ...process.env,
      PATH: `${shimDir}:${process.env.PATH ?? ''}`,
      [INVOCATION_TURN_ENV]: 'turn-0-token',
    };
    const shell = (command: string, cwd = repo) =>
      spawnSync('/bin/sh', ['-c', command], { cwd, env, encoding: 'utf8', timeout: 30_000 });
    // The exact false-failure shapes from the real OpenCode full run.
    const wrapped = shell(
      `cd ${repo} && krx memory capture "$PWD" --payload-file /tmp/p.json --json 2>&1 | head -80; echo done`,
    );
    assert.equal(wrapped.status, 0);
    const substitution = shell(
      'krx memory curate "$(pwd)" --task t --apply sha256:x --yes --json | head -40',
    );
    assert.equal(substitution.status, 0);
    const failed = shell('krx memory capture . --fail --json; echo masked');
    assert.equal(failed.status, 0); // the shell masks the real exit; the ledger must not
    const kyrbis = shell('kyrbis memory status --json');
    assert.equal(kyrbis.status, 0);
    assert.equal(readInvocationJournalCount(channel.journalPath), 4);
    const collected = collectHarnessInvocations(channel);
    assert.ok(collected.records, 'attested journal must parse');
    assert.equal(collected.records?.length, 4);
    const first = collected.records?.[0];
    assert.deepEqual(first?.argv, [
      'krx',
      'memory',
      'capture',
      repo,
      '--payload-file',
      '/tmp/p.json',
      '--json',
    ]);
    assert.equal(first?.cwd, repo);
    assert.equal(first?.exitCode, 0);
    assert.equal(first?.turnId, 'turn-0-token', 'the wrapper records the env turn token');
    assert.equal(first?.stderr, 'noise-stderr\n');
    assert.ok(first?.stdout.startsWith('{"version":2'));
    assert.ok(!first?.stdout.includes('noise-stderr'), 'stdout/stderr stay independent');
    const failedRecord = collected.records?.[2];
    assert.equal(failedRecord?.exitCode, 3, 'the real CLI exit is recorded, not the shell mask');
    assert.equal(collected.records?.[3]?.name, 'kyrbis');
    // Derive evidence through the persisted-envelope contract (identity turn range).
    const persisted = {
      ...collected,
      turnRanges: [{ turn: 0, start: 0, end: 4, completed: true, turnId: 'turn-0-token' }],
    };
    const derived = deriveLedgerCommandEvidence(persisted) as { commands: HostCommandEvidence[] };
    assert.ok(!('failure' in derived));
    assert.deepEqual(extractTypedWriterOutput(derived.commands.slice(0, 1)), {
      action: 'created',
      reasonCode: 'typed-create-ready',
    });
    // The masked failure never counts as a successful typed writer.
    assert.equal(extractTypedWriterOutput(derived.commands.slice(2, 3)), undefined);
    // Non-fixture commands never enter the ledger: a same-name fake executable run
    // by path leaves no record, and the strict text path still rejects it.
    const fakeDir = join(root, 'fake');
    mkdirSync(fakeDir, { recursive: true });
    writeFileSync(join(fakeDir, 'krx'), '#!/bin/sh\necho \'{"action":"created"}\'\n');
    chmodSync(join(fakeDir, 'krx'), 0o755);
    const fake = shell(`${fakeDir}/krx memory capture . --json`);
    assert.equal(fake.status, 0);
    assert.equal(
      readInvocationJournalCount(channel.journalPath),
      4,
      'no ledger record for a non-fixture executable',
    );
    // Tampered shim bytes invalidate the whole ledger (fail closed, no text fallback).
    writeFileSync(join(shimDir, 'krx'), '#!/bin/sh\nexec true\n');
    const tampered = collectHarnessInvocations(channel);
    assert.equal(tampered.records, null);
    assert.ok(
      'failure' in deriveLedgerCommandEvidence({ ...tampered, turnRanges: [] }),
      'a replaced shim can never prove typed commands',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('journal replacement and permission widening fail closed at collection', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-ledger-'));
  try {
    const packageRoot = join(root, 'candidate');
    mkdirSync(join(packageRoot, 'bin'), { recursive: true });
    writeFileSync(join(packageRoot, 'bin', 'krx.mjs'), 'console.log("{}");\n');
    writeFileSync(join(packageRoot, 'bin', 'kyrbis.mjs'), 'console.log("{}");\n');
    const channel = installHarnessInvocationLedger({
      root,
      shimDir: join(root, 'shim'),
      packageRoot,
      nodeBin: process.execPath,
    });
    // Replace the journal file (new inode) — attestation must detect it.
    const original = readFileSync(channel.journalPath);
    rmSync(channel.journalPath);
    writeFileSync(channel.journalPath, original);
    assert.equal(collectHarnessInvocations(channel).records, null);
    // Restore identity is impossible; a fresh channel with widened permissions fails too.
    const channel2 = installHarnessInvocationLedger({
      root,
      shimDir: join(root, 'shim2'),
      packageRoot,
      nodeBin: process.execPath,
    });
    chmodSync(channel2.journalPath, 0o644);
    assert.equal(collectHarnessInvocations(channel2).records, null);
    assert.equal(readInvocationJournalCount(join(root, 'missing.jsonl')), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
