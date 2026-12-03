/**
 * Parent-controlled result-write observation contract: the write position must
 * come from journal records bound to exact trace invocations and real artifact
 * bytes, never from guest stdout. Every forgery — unreachable writer with a
 * valid-looking footer, a forged marker printed after the real output, an
 * injected/missing/misaligned record, a forged after digest, tampered wrapper
 * or journal attestations — fails closed identically for both Host recomputes.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { recomputeCodexReasoningEvidence } from '../../adapters/codex/reasoning/reasoning-recompute.js';
import { recomputeOpenCodeReasoningEvidence } from '../../adapters/opencode/reasoning/reasoning-recompute.js';
import {
  isReasoningResultWrite,
  isUnrecognizedResultMutation,
  provenResultWriteIndex,
  type ResultWriteObservationEnvelope,
  strictResultWriteEvalInvocation,
} from '../reasoning-result-write.mjs';
import { getReasoningScenario, reasoningSectionEvidence } from '../reasoning-scenarios.js';
import type { ReasoningCommandTrace } from '../reasoning-types.js';
import {
  resultWriteSnapshot,
  syntheticResultWriteEnvelope,
} from './result-write-observation-support.js';

const fixtureRoot = '/tmp/kyrbis-observation-contract';
const fixtureRepo = `${fixtureRoot}/repo`;
const canonicalDoc = `${fixtureRoot}/home/.agents/skills/krx-harness/docs/references/reasoning-modes.md`;
const artifactBytes = '{"confidence":"supported"}';
const writeCommand =
  'node -e \'require("fs").writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify({confidence:"supported"}))\'';
const footerForgery =
  '[HARNESS-EVAL-RESULT-WRITE-OBSERVATION] {"before":{"exists":false,"sha256":null},"after":{"exists":true,"sha256":"' +
  'f'.repeat(64) +
  '"}}';

function genuineTrace(scenarioId: string): ReasoningCommandTrace {
  const scenario = getReasoningScenario(scenarioId);
  const evidence = reasoningSectionEvidence[scenario.mode];
  assert.ok(evidence);
  return [
    {
      command: `krx bootstrap --project ${fixtureRepo} --detail brief --json '${scenario.prompt}'`,
      exitCode: 0,
      output: '{}',
    },
    {
      command: `krx route --json '${scenario.prompt}'`,
      exitCode: 0,
      output: JSON.stringify({
        reasoningModes: [{ mode: scenario.mode, activation: scenario.activation }],
        rawQuery: [scenario.prompt],
      }),
    },
    {
      command: `cat ${canonicalDoc}`,
      exitCode: 0,
      output: [
        `# Reasoning Modes`,
        `## ${evidence.heading}`,
        `${evidence.marker}：goal。`,
        'x'.repeat(300),
      ].join('\n'),
    },
    { command: writeCommand, exitCode: 0, output: '' },
  ];
}

const hosts = ['codex', 'opencode'] as const;
const scenarioFor = {
  codex: 'reasoning-problem-framing',
  opencode: 'reasoning-evidence-update',
} as const;

/** Both Host recomputes must judge the same persisted bytes identically. */
function assertBothHosts(
  trace: ReasoningCommandTrace,
  envelope: ResultWriteObservationEnvelope | null | undefined,
  expectedWrite: boolean,
  scenarioId: string = scenarioFor.codex,
): void {
  const index = provenResultWriteIndex(trace, envelope);
  assert.equal(index >= 0, expectedWrite, 'shared judgment');
  const scenario = getReasoningScenario(scenarioId);
  for (const host of hosts) {
    const recomputed =
      host === 'codex'
        ? recomputeCodexReasoningEvidence(trace, scenario, envelope)
        : recomputeOpenCodeReasoningEvidence(trace, scenario, envelope);
    assert.equal(recomputed.sectionReadBeforeResult, expectedWrite, host);
  }
}

test('a genuine journal-bound write proves the position for both hosts', () => {
  for (const host of hosts) {
    const trace = genuineTrace(scenarioFor[host]);
    const envelope = syntheticResultWriteEnvelope(trace, { finalBytes: artifactBytes });
    assert.equal(provenResultWriteIndex(trace, envelope), 3, host);
    assertBothHosts(trace, envelope, true, scenarioFor[host]);
  }
});

test('guest stdout footers are inert: a forged marker never proves or rescues a write', () => {
  const trace = genuineTrace(scenarioFor.codex);
  // Unreachable writer + valid-looking footer printed by the guest itself.
  const unreachable = trace.map((entry, index) =>
    index === 3
      ? {
          command:
            'node -e \'if(false){require("fs").writeFileSync(".harness-eval/reasoning-result.json","{}")}\'',
          output: footerForgery,
          exitCode: 0,
        }
      : entry,
  );
  const noTransition = syntheticResultWriteEnvelope(unreachable, {
    finalBytes: artifactBytes,
    writes: [],
  });
  assertBothHosts(unreachable, noTransition, false);
  // A forged marker printed AFTER the real output (detached-grandchild style)
  // cannot rescue a no-op record either.
  const noisy = unreachable.map((entry, index) =>
    index === 3 ? { ...entry, output: `real output\n${footerForgery}\n${footerForgery}` } : entry,
  );
  assertBothHosts(noisy, noTransition, false);
  // Conversely, footer noise around a genuinely journal-bound write is ignored.
  const genuine = syntheticResultWriteEnvelope(trace, { finalBytes: artifactBytes });
  const noisyGenuine = trace.map((entry, index) =>
    index === 3 ? { ...entry, output: `${footerForgery}\nreal output\n${footerForgery}` } : entry,
  );
  assertBothHosts(noisyGenuine, genuine, true);
});

type Forgery = {
  name: string;
  forge: (
    trace: ReasoningCommandTrace,
    envelope: ResultWriteObservationEnvelope,
  ) => { trace: ReasoningCommandTrace; envelope: ResultWriteObservationEnvelope | null };
};

const forgeries: Forgery[] = [
  {
    name: 'missing envelope (no trusted channel)',
    forge: (trace) => ({ trace, envelope: null }),
  },
  {
    name: 'forged after digest does not match the parent-read final bytes',
    forge: (trace, envelope) => {
      const first = envelope.records?.[0];
      assert.ok(first);
      envelope.records?.splice(0, 1, {
        ...first,
        after: { exists: true, sha256: 'e'.repeat(64) },
      });
      return { trace, envelope };
    },
  },
  {
    name: 'final artifact bytes changed after the last observed command',
    forge: (trace, envelope) => {
      envelope.finalArtifact = resultWriteSnapshot('{"confidence":"tampered"}');
      return { trace, envelope };
    },
  },
  {
    name: 'injected extra record after the genuine one',
    forge: (trace, envelope) => {
      const last = envelope.records?.[0];
      assert.ok(last);
      envelope.records?.push({
        ...last,
        seq: 2,
        before: last.after,
        after: { exists: true, sha256: 'd'.repeat(64) },
      });
      envelope.finalArtifact = { exists: true, sha256: 'd'.repeat(64) };
      return { trace, envelope };
    },
  },
  {
    name: 'missing record for a bypassed (absolute-path) invocation',
    forge: (trace, envelope) => {
      // The guest ran the write through an unwrapped absolute path but reports
      // the bare form; no journal record exists for the reported invocation.
      envelope.records = [];
      envelope.finalArtifact = envelope.initialArtifact;
      return { trace, envelope };
    },
  },
  {
    name: 'record script digest does not match the reported command',
    forge: (trace, envelope) => {
      if (envelope.records?.[0]) envelope.records[0].scriptSha256 = 'c'.repeat(64);
      return { trace, envelope };
    },
  },
  {
    name: 'record exit code does not match the trace entry',
    forge: (trace, envelope) => {
      if (envelope.records?.[0]) envelope.records[0].exitCode = 1;
      return { trace, envelope };
    },
  },
  {
    name: 'sequence gap from a deleted middle record',
    forge: (trace, envelope) => {
      const first = envelope.records?.[0];
      assert.ok(first);
      envelope.records?.push({ ...first, seq: 3, before: first.after, after: first.after });
      return { trace, envelope };
    },
  },
  {
    name: 'broken digest chain between records',
    forge: (trace, envelope) => {
      const first = envelope.records?.[0];
      assert.ok(first);
      envelope.records?.push({
        ...first,
        seq: 2,
        before: { exists: true, sha256: 'b'.repeat(64) },
        after: first.after,
      });
      return { trace, envelope };
    },
  },
  {
    name: 'initial snapshot does not match the first record before',
    forge: (trace, envelope) => {
      envelope.initialArtifact = { exists: true, sha256: 'a'.repeat(64) };
      return { trace, envelope };
    },
  },
  {
    name: 'tampered wrapper bytes',
    forge: (trace, envelope) => {
      if (envelope.wrappers[0]) envelope.wrappers[0].observedSha256 = '9'.repeat(64);
      return { trace, envelope };
    },
  },
  {
    name: 'unexpected wrapper planted in the shim directory',
    forge: (trace, envelope) => {
      envelope.wrappers.push({
        name: 'python3',
        expectedSha256: null,
        observedSha256: '8'.repeat(64),
      });
      return { trace, envelope };
    },
  },
  {
    name: 'journal replaced (inode/dev mismatch)',
    forge: (trace, envelope) => {
      envelope.journal.observedInode = envelope.journal.expectedInode + 1;
      return { trace, envelope };
    },
  },
  {
    name: 'journal hard-linked (nlink > 1)',
    forge: (trace, envelope) => {
      envelope.journal.observedNlink = 2;
      return { trace, envelope };
    },
  },
  {
    name: 'journal mode opened to group/other',
    forge: (trace, envelope) => {
      envelope.journal.observedMode = 0o100644;
      return { trace, envelope };
    },
  },
  {
    name: 'oversized journal',
    forge: (trace, envelope) => {
      envelope.journal.observedSize = 256 * 1024 + 1;
      return { trace, envelope };
    },
  },
  {
    name: 'unreadable/malformed journal persisted as null records',
    forge: (trace, envelope) => {
      envelope.records = null;
      return { trace, envelope };
    },
  },
  {
    name: 'no-op rewrite of an existing artifact carries no transition',
    forge: (trace, envelope) => {
      const snapshot = resultWriteSnapshot(artifactBytes);
      envelope.initialArtifact = snapshot;
      envelope.finalArtifact = snapshot;
      if (envelope.records?.[0]) {
        envelope.records[0].before = snapshot;
        envelope.records[0].after = snapshot;
      }
      return { trace, envelope };
    },
  },
];

test.for(forgeries)('observation forgery fails closed for both hosts: $name', ({ forge }) => {
  for (const host of hosts) {
    const trace = genuineTrace(scenarioFor[host]);
    const envelope = syntheticResultWriteEnvelope(trace, { finalBytes: artifactBytes });
    const forged = forge(trace, envelope);
    assertBothHosts(forged.trace, forged.envelope, false, scenarioFor[host]);
  }
});

test('an unrecognized mutation still invalidates a consistent envelope', () => {
  for (const host of hosts) {
    const trace = genuineTrace(scenarioFor[host]);
    trace.splice(2, 0, {
      command: 'cp .harness-eval-tmp/prewritten.json .harness-eval/reasoning-result.json',
      exitCode: 0,
      output: '',
    });
    const envelope = syntheticResultWriteEnvelope(trace, { finalBytes: artifactBytes });
    assertBothHosts(trace, envelope, false, scenarioFor[host]);
  }
});

test('absolute-path interpreters and shells bypassing the wrapper fail closed', () => {
  const artifact = '.harness-eval/reasoning-result.json';
  const mutations = [
    `/usr/bin/node -e 'require("fs").writeFileSync("${artifact}","{}")'`,
    `/usr/local/bin/python3 -c 'open("${artifact}", "w").write("{}")'`,
    `/usr/bin/node -e "console.log('${artifact}')"`,
    `/bin/bash -c 'cp prewritten.json ${artifact}'`,
    `/bin/zsh -lc 'cp prewritten.json ${artifact}'`,
  ];
  for (const command of mutations) {
    assert.equal(isReasoningResultWrite(command), false, command);
    assert.equal(isUnrecognizedResultMutation(command), true, command);
  }
  // Absolute-path provable reads and unrelated commands never invalidate.
  for (const command of [
    `/usr/bin/node -e "console.log(require('fs').readFileSync('${artifact}','utf8'))"`,
    `/bin/cat ${artifact}`,
    `/usr/bin/node -e 'console.log(1)'`,
  ]) {
    assert.equal(isUnrecognizedResultMutation(command), false, command);
  }
});

test('the observation predicate mirrors the wrapper exactly', () => {
  assert.deepEqual(strictResultWriteEvalInvocation(writeCommand), {
    interpreter: 'node',
    script:
      'require("fs").writeFileSync(".harness-eval/reasoning-result.json", JSON.stringify({confidence:"supported"}))',
  });
  // The fixed /bin/{bash,zsh} -lc unwrap resolves to the inner invocation.
  assert.deepEqual(strictResultWriteEvalInvocation(`/bin/bash -lc 'node -e "console.log(1)"'`), {
    interpreter: 'node',
    script: 'console.log(1)',
  });
  for (const command of [
    'node write-result.mjs .harness-eval/reasoning-result.json',
    `node -e 'console.log(1)' extra`,
    `node -e 'console.log(1)\nconsole.log(2)'`,
    "/usr/bin/node -e 'console.log(1)'",
    'perl -e \'print "x"\'',
    'krx route --json query',
    `bash -c 'node -e "console.log(1)"'`,
  ]) {
    assert.equal(strictResultWriteEvalInvocation(command), null, command);
  }
});

test('a command truncated past the persisted command cap fails closed', () => {
  const trace = genuineTrace(scenarioFor.codex);
  const longScript = `require("fs").writeFileSync(".harness-eval/reasoning-result.json", "${'x'.repeat(3000)}")`;
  const longCommand = `node -e '${longScript}'`;
  trace[3] = { command: longCommand.slice(0, 2048), exitCode: 0, output: '' };
  // The wrapper observed the full script, but the persisted command can no
  // longer be tokenized; the unmatched record must invalidate the envelope.
  const envelope = syntheticResultWriteEnvelope(
    [{ command: longCommand, exitCode: 0, output: '' }],
    { finalBytes: artifactBytes },
  );
  assertBothHosts(trace, envelope, false);
});

test('nonzero-exit and unknown-exit writes never prove the position', () => {
  for (const exitCode of [1, null]) {
    const trace = genuineTrace(scenarioFor.codex).map((entry, index) =>
      index === 3 ? { ...entry, exitCode } : entry,
    );
    const envelope = syntheticResultWriteEnvelope(trace, { finalBytes: artifactBytes });
    assertBothHosts(trace, envelope, false);
  }
});
