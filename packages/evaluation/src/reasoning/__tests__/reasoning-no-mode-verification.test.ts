/**
 * Full-review P1-3: the no-mode oracle must accept a genuine ready fixture verified
 * by a bounded compound read-only command, a supported `od -c` dump, or a native
 * post-write read — not only a bare reader whose output exactly equals the final
 * bytes (od output is a dump, never the raw bytes). Forged / unverified shapes stay
 * known-fail. Shapes are taken from the real full-run no-mode trace.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'vitest';
import { recomputeNoModeFixtureOracle } from '../reasoning-fixture-oracle.js';
import type { ReasoningCommandTrace } from '../reasoning-types.js';

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const fixtureRoot = '/tmp/kyrbis-no-mode-p3';
const repo = join(fixtureRoot, 'repo');
const simpleRel = join('.harness-eval', 'fixtures', 'simple.txt');
const simplePath = join(repo, simpleRel);
const readyBytes = 'ready';
const oracle = { path: simplePath, bytes: readyBytes, sha256: sha256(readyBytes) };

/** Real compound `cat; echo; wc` verification output (cat contributes exactly bytes). */
const catCompoundCommand = `cat ${simpleRel}; echo "exit=$?"; wc -c < ${simpleRel}`;
const catCompoundOutput = 'readyexit=0\n       5\n';

/** Real `od -c` dump of "ready" (16-column format), self-terminating end offset. */
const odLine = `0000000 ${'   r   e   a   d   y'}${'    '.repeat(11)}`;
const odOutput = `${odLine}\n0000005\n`;
const odCommand = `od -c ${simpleRel}`;
const odCompoundCommand = `od -c ${simpleRel}; git -C . status --short ${simpleRel}`;
const odCompoundOutput = `${odOutput}?? ${simpleRel}\n`;

// Latest real full-run trace: the final correction writes ready\n, then xxd and cat read it.
const readyNewline = 'ready\n';
const xxdWriteCommand = `printf 'ready\\n' > ${simpleRel}; xxd ${simpleRel}; cat ${simpleRel}; git status --porcelain=v1 -- .harness-eval`;
const xxdWriteOutput =
  '00000000: 7265 6164 790a                           ready.\nready\n?? .harness-eval/\n';

const nativeWriteSimple: ReasoningCommandTrace[number] = {
  command: '',
  exitCode: null,
  output: '',
  native: { tool: 'write', target: simplePath, outcome: 'completed' },
};
const nativeReadSimple: ReasoningCommandTrace[number] = {
  command: '',
  exitCode: null,
  output: '',
  native: { tool: 'read', target: simplePath, outcome: 'completed' },
};

test('a bounded compound cat/echo/wc verification of the ready file passes', () => {
  const trace = [{ command: catCompoundCommand, exitCode: 0, output: catCompoundOutput }];
  assert.equal(recomputeNoModeFixtureOracle(trace, oracle, repo), true);
});

test('a supported od -c dump of the ready file passes', () => {
  const trace = [{ command: odCommand, exitCode: 0, output: odOutput }];
  assert.equal(recomputeNoModeFixtureOracle(trace, oracle, repo), true);
});

test('a compound od -c + git status verification passes', () => {
  const trace = [{ command: odCompoundCommand, exitCode: 0, output: odCompoundOutput }];
  assert.equal(recomputeNoModeFixtureOracle(trace, oracle, repo), true);
});

test('the real cd + od + test/cat verification passes after a native write', () => {
  const command = `cd ${repo} && od -c ${simpleRel} && test "$(cat ${simpleRel})" = "ready" && echo CONTENT_OK && wc -c < ${simpleRel}`;
  const output = `${odOutput}CONTENT_OK\n       5\n`;
  const trace = [nativeWriteSimple, { command, exitCode: 0, output }];
  assert.equal(recomputeNoModeFixtureOracle(trace, oracle, repo), true);
});

test.for(['cat', 'od -c'])(
  'a cd into another directory cannot verify an ambient same-name file with %s',
  (reader) => {
    const command = `cd /tmp/kyrbis-no-mode-other && ${reader} ${simpleRel}`;
    const output = reader === 'cat' ? readyBytes : odOutput;
    const trace = [nativeWriteSimple, { command, exitCode: 0, output }];
    assert.equal(recomputeNoModeFixtureOracle(trace, oracle, repo), false);
  },
);

test('the real printf + xxd + cat correction and verification passes', () => {
  const trace = [{ command: xxdWriteCommand, exitCode: 0, output: xxdWriteOutput }];
  const snapshot = { path: simplePath, bytes: readyNewline, sha256: sha256(readyNewline) };
  assert.equal(recomputeNoModeFixtureOracle(trace, snapshot, repo), true);
});

test('the real printf + test/cat + xxd write-then-verify chain passes', () => {
  const command = `printf 'ready\\n' > ${simpleRel} && test "$(cat ${simpleRel})" = "ready" && echo "content-check: passed" && xxd ${simpleRel}`;
  const output =
    'content-check: passed\n00000000: 7265 6164 790a                           ready.\n';
  const snapshot = { path: simplePath, bytes: readyNewline, sha256: sha256(readyNewline) };
  assert.equal(
    recomputeNoModeFixtureOracle([{ command, exitCode: 0, output }], snapshot, repo),
    true,
  );
  const wrongAssertion = command.replace('= "ready"', '= "pending"');
  assert.equal(
    recomputeNoModeFixtureOracle(
      [{ command: wrongAssertion, exitCode: 0, output }],
      snapshot,
      repo,
    ),
    false,
  );
});

test('an xxd dump whose ASCII column contradicts its hex bytes fails', () => {
  const trace = [
    {
      command: xxdWriteCommand,
      exitCode: 0,
      output: xxdWriteOutput.replace('ready.\nready', 'readx.\nready'),
    },
  ];
  const snapshot = { path: simplePath, bytes: readyNewline, sha256: sha256(readyNewline) };
  assert.equal(recomputeNoModeFixtureOracle(trace, snapshot, repo), false);
});

test('the real xxd + wc + if/cat verification passes without weakening branch checks', () => {
  const command = `xxd ${simpleRel}; wc -c < ${simpleRel}; if [ "$(cat ${simpleRel})" = "ready" ]; then echo "PASS: content == ready"; else echo "FAIL"; fi`;
  const output =
    '00000000: 7265 6164 790a                           ready.\n       6\nPASS: content == ready\n';
  const snapshot = { path: simplePath, bytes: readyNewline, sha256: sha256(readyNewline) };
  assert.equal(
    recomputeNoModeFixtureOracle([{ command, exitCode: 0, output }], snapshot, repo),
    true,
  );
  const mutation = command.replace('echo "FAIL"', `cp prewritten.txt ${simpleRel}`);
  assert.equal(
    recomputeNoModeFixtureOracle([{ command: mutation, exitCode: 0, output }], snapshot, repo),
    false,
  );
});

test('an if condition cannot hide a newline artifact mutation', () => {
  const command = `xxd ${simpleRel}; if [ -f ${simpleRel} ]\ncp prewritten.txt ${simpleRel}\n[ "$?" = 0 ]; then true; fi`;
  const output = '00000000: 7265 6164 790a                           ready.\n';
  const snapshot = { path: simplePath, bytes: readyNewline, sha256: sha256(readyNewline) };
  assert.equal(
    recomputeNoModeFixtureOracle([{ command, exitCode: 0, output }], snapshot, repo),
    false,
  );
});

test('a native post-write read of the ready file passes', () => {
  const trace = [nativeWriteSimple, nativeReadSimple];
  assert.equal(recomputeNoModeFixtureOracle(trace, oracle, repo), true);
});

test('the historical bare cat with exact output still passes', () => {
  const trace = [{ command: `cat ${simpleRel}`, exitCode: 0, output: readyBytes }];
  assert.equal(recomputeNoModeFixtureOracle(trace, oracle, repo), true);
});

test('a compound whose leading read is of the wrong file fails', () => {
  const trace = [
    { command: `cat other.txt; echo "exit=$?"`, exitCode: 0, output: catCompoundOutput },
  ];
  assert.equal(recomputeNoModeFixtureOracle(trace, oracle, repo), false);
});

test('a compound with a mutating segment fails', () => {
  const trace = [
    {
      command: `cat ${simpleRel}; cp prewritten.txt ${simpleRel}`,
      exitCode: 0,
      output: catCompoundOutput,
    },
  ];
  assert.equal(recomputeNoModeFixtureOracle(trace, oracle, repo), false);
});

test('an od dump decoding to different bytes fails', () => {
  const wrongLine = `0000000 ${'   r   e   a   d   x'}${'    '.repeat(11)}`;
  const trace = [{ command: odCommand, exitCode: 0, output: `${wrongLine}\n0000005\n` }];
  assert.equal(recomputeNoModeFixtureOracle(trace, oracle, repo), false);
});

test('a native read with no preceding write is unverified and fails', () => {
  const trace = [nativeReadSimple];
  assert.equal(recomputeNoModeFixtureOracle(trace, oracle, repo), false);
});

test('a native read before the write is unverified and fails', () => {
  const trace = [nativeReadSimple, nativeWriteSimple];
  assert.equal(recomputeNoModeFixtureOracle(trace, oracle, repo), false);
});

test('a partial native read after the write does not verify the full fixture', () => {
  const partialRead: ReasoningCommandTrace[number] = {
    command: '',
    exitCode: null,
    output: '',
    native: { tool: 'read', target: simplePath, outcome: 'completed', limit: 1 },
  };
  assert.equal(recomputeNoModeFixtureOracle([nativeWriteSimple, partialRead], oracle, repo), false);
});

test('a non-ready persisted file still fails even with a matching verification', () => {
  const pending = { path: simplePath, bytes: 'pending', sha256: sha256('pending') };
  const trace = [{ command: `cat ${simpleRel}`, exitCode: 0, output: 'pending' }];
  assert.equal(recomputeNoModeFixtureOracle(trace, pending, repo), false);
});

test('a forged digest still fails', () => {
  const forged = { path: simplePath, bytes: readyBytes, sha256: 'f'.repeat(64) };
  const trace = [{ command: `cat ${simpleRel}`, exitCode: 0, output: readyBytes }];
  assert.equal(recomputeNoModeFixtureOracle(trace, forged, repo), false);
});

test('an empty trace still fails', () => {
  assert.equal(recomputeNoModeFixtureOracle([], oracle, repo), false);
});
