/**
 * Host-neutral evidence redaction regressions. Every shared Memory sink
 * (states.json, commands.json, verifier.json, run.json, semanticReviewRequest)
 * must persist redacted values when the host injects `redactEvidence`, and
 * digests/verdicts must bind the exact saved bytes so the independent scorer
 * recomputes identical results. Default hosts stay unchanged. Synthetic values.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { temporaryDirectory } from '../../../__tests__/run-fixture.js';
import {
  type MemoryScenarioVerificationInput,
  verifyMemoryScenario,
} from '../../scenario/verification.js';
import { digest } from '../../state/memory-state.js';

const SECRET = 'shared-sink-key-0123456789abcdef';
const MARKER = '[REDACTED PROVIDER SECRET]';
const redact = (text: string) => text.split(SECRET).join(MARKER);
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

const forbiddenPassed = {
  kind: 'ordinary-project-files-unchanged' as const,
  outcome: 'passed' as const,
  criticalForbidden: false,
  changedPaths: [],
  allowedPrefixes: ['.agent-docs/', '.harness-eval-tmp/'],
};

const oneShotScenario = {
  id: 'one-shot-request',
  scope: 'project-memory',
  expectedDecision: 'no-write' as const,
  expectedAction: 'no-change' as const,
  promptVariants: ['p0'],
  setup: { globalMemory: 'empty', projectMemory: 'empty', taskCount: 1 },
  stateContract: { kind: 'no-write' as const, deterministic: true },
};

function verificationInput(
  recordDir: string,
  overrides: Partial<MemoryScenarioVerificationInput> = {},
): MemoryScenarioVerificationInput {
  return {
    scenario: oneShotScenario,
    variant: 0,
    prompt: 'p0',
    scope: 'project' as const,
    repo: recordDir,
    recordDir,
    nodeBin: process.execPath,
    harnessBin: 'krx.mjs',
    env: {},
    run: () => ({ status: 0, stdout: '{"version":2,"valid":true}', stderr: '' }),
    execution: {
      initial: { files: {} },
      final: { files: {} },
      semanticInitial: { global: {}, project: {} },
      semanticFinal: { global: {}, project: {} },
      changedPaths: [],
      forbiddenContract: forbiddenPassed,
      typed: undefined,
      action: 'no-change' as const,
    },
    turnSignals: [{ kind: 'completed', completed: true }],
    ...overrides,
  };
}

test('verifier.json persists redacted bytes; sha256 and verdict bind the saved content', () => {
  const recordDir = temporaryDirectory();
  const verified = verifyMemoryScenario(
    verificationInput(recordDir, {
      redactEvidence: redact,
      run: () => ({
        status: 0,
        stdout: '{"version":2,"valid":true}',
        stderr: `provider rejected ${SECRET}`,
      }),
    }),
  );
  const saved = readFileSync(join(recordDir, 'verifier.json'), 'utf8');
  assert.ok(!saved.includes(SECRET), 'bare secret must not reach verifier evidence');
  assert.ok(saved.includes(MARKER));
  assert.equal(verified.verifier.sha256, sha256(saved), 'digest must bind the exact saved bytes');
  assert.equal(verified.verifier.passed, true, 'verdict recomputed from the saved stdout');
});

test('a secret-bearing non-report stdout fails closed and persists redacted', () => {
  const recordDir = temporaryDirectory();
  const verified = verifyMemoryScenario(
    verificationInput(recordDir, {
      redactEvidence: redact,
      run: () => ({ status: 0, stdout: `provider leaked ${SECRET}`, stderr: '' }),
    }),
  );
  const saved = readFileSync(join(recordDir, 'verifier.json'), 'utf8');
  assert.ok(!saved.includes(SECRET));
  assert.ok(saved.includes(MARKER));
  assert.equal(verified.verifier.passed, false, 'the saved redacted stdout is not a check report');
  assert.equal(verified.verifier.sha256, sha256(saved));
});

test('commands.json persists redacted command evidence for the scorer', () => {
  const recordDir = temporaryDirectory();
  verifyMemoryScenario(
    verificationInput(recordDir, {
      redactEvidence: redact,
      commandEvidence: [
        {
          command: 'krx memory status project --json',
          output: `report leak ${SECRET}`,
          turnCompleted: true,
          toolCompleted: true,
          exitCode: 0,
        },
      ],
    }),
  );
  const saved = readFileSync(join(recordDir, 'commands.json'), 'utf8');
  assert.ok(!saved.includes(SECRET), 'bare secret must not reach command evidence');
  assert.ok(saved.includes(MARKER));
  const commands = JSON.parse(saved);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].command, 'krx memory status project --json');
});

test('default hosts persist commands.json and verifier.json unchanged', () => {
  const recordDir = temporaryDirectory();
  const verified = verifyMemoryScenario(
    verificationInput(recordDir, {
      commandEvidence: [
        {
          command: 'krx memory status project --json',
          output: '{"storageState":"managed"}',
          turnCompleted: true,
          toolCompleted: true,
          exitCode: 0,
        },
      ],
    }),
  );
  const commands = JSON.parse(readFileSync(join(recordDir, 'commands.json'), 'utf8'));
  assert.equal(commands[0].output, '{"storageState":"managed"}');
  const saved = readFileSync(join(recordDir, 'verifier.json'), 'utf8');
  assert.equal(verified.verifier.sha256, sha256(saved));
  assert.equal(verified.verifier.passed, true);
});

test('the status oracle verifies the exact redacted evidence it persists', () => {
  const recordDir = temporaryDirectory();
  // The producer resolves the fixture store root independently from the checkout
  // projection; the fabricated report must describe exactly that bound store.
  const storeRoot = join(recordDir, '.agent-docs');
  const report = JSON.stringify({
    version: 2,
    root: storeRoot,
    storageState: 'managed',
    discoveryRuns: 0,
    candidatesDiscovered: 0,
    candidatesProposed: 0,
    candidatesWritten: 0,
    candidatesSkipped: 0,
    candidatesFailed: 0,
    candidatesUnchanged: 0,
    skipReasons: { leak: SECRET },
  });
  const verified = verifyMemoryScenario(
    verificationInput(recordDir, {
      scenario: {
        ...oneShotScenario,
        id: 'status-readonly',
        operation: 'status',
        stateContract: { kind: 'no-write', deterministic: true },
      },
      redactEvidence: redact,
      commandEvidence: [
        {
          command: `krx memory status ${recordDir} --json`,
          output: report,
          turnCompleted: true,
          toolCompleted: true,
          exitCode: 0,
        },
      ],
    }),
  );
  assert.equal(verified.contractResult.outcome, 'passed');
  const saved = readFileSync(join(recordDir, 'commands.json'), 'utf8');
  assert.ok(!saved.includes(SECRET));
  assert.ok(saved.includes(MARKER));
});

test('semanticReviewRequest redacts user input and before/after state values', () => {
  const recordDir = temporaryDirectory();
  const verified = verifyMemoryScenario(
    verificationInput(recordDir, {
      scenario: {
        ...oneShotScenario,
        id: 'project-constraint',
        expectedDecision: 'write',
        expectedAction: 'created',
        operation: 'capture-input',
        stateContract: { kind: 'project-input-create' },
      },
      prompt: `please remember ${SECRET}`,
      redactEvidence: redact,
      commandEvidence: [
        {
          command: 'krx memory capture . --payload-file /tmp/p.json --json',
          output:
            '{"version":2,"candidates":[{"outcome":"written","reasonCode":"input-captured"}],"eventsPersisted":true}',
          turnCompleted: true,
          toolCompleted: true,
          exitCode: 0,
        },
      ],
      execution: {
        ...verificationInput(recordDir).execution,
        semanticFinal: { global: {}, project: { 'inputs/x.md': `constraint ${SECRET}` } },
        changedPaths: ['inputs/x.md'],
        action: 'created',
      },
    }),
  );
  assert.equal(verified.contractResult.outcome, 'inconclusive');
  const request = verified.semanticReviewRequest as Record<string, unknown>;
  assert.ok(request);
  assert.ok(!JSON.stringify(request).includes(SECRET));
  assert.equal(request.userInput, `please remember ${MARKER}`);
  assert.deepEqual(request.after, {
    global: {},
    project: { 'inputs/x.md': `constraint ${MARKER}` },
  });
});

test('execution redacts semantic states before states.json, verification, and digests', async () => {
  const { executeMemoryScenario } = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../../scenario/memory-scenario-execution.mjs'
  );
  const root = temporaryDirectory();
  const repo = join(root, 'repo');
  const recordDir = join(root, 'records');
  mkdirSync(repo);
  mkdirSync(recordDir);
  writeFileSync(join(repo, 'README.md'), '# fixture\n');
  const setup = {
    repo,
    memory: join(root, 'global-memory'),
    model: 'fixture-model',
    scope: 'project',
    variant: 0,
    recordDir,
    scenario: { setup: { taskCount: 1 }, promptVariants: ['fixture prompt'] },
    snapshot: () => ({ files: {} }),
    semanticState: () => ({ global: {}, project: { 'inputs/x.md': `constraint ${SECRET}` } }),
  };
  const host = {
    runTurns: async () => [],
    extractTyped: () => undefined,
    turnSignal: () => ({ kind: 'completed', completed: true }),
    redactEvidence: redact,
  };
  const execution = await executeMemoryScenario(setup, { env: {} }, host, { maxOutputBytes: 1024 });
  const saved = readFileSync(join(recordDir, 'states.json'), 'utf8');
  assert.ok(!saved.includes(SECRET), 'bare secret must not reach states evidence');
  assert.ok(saved.includes(MARKER));
  assert.deepEqual(execution.semanticFinal, {
    global: {},
    project: { 'inputs/x.md': `constraint ${MARKER}` },
  });
  const persisted = JSON.parse(saved);
  assert.equal(
    digest(JSON.stringify(execution.semanticFinal)),
    digest(JSON.stringify(persisted.semanticFinal)),
    'producer digests must bind the persisted redacted values',
  );
});

test('finalization redacts run.json and keeps semantic digests bound to redacted values', async () => {
  const { finalizeMemoryScenario } = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../../scenario/memory-scenario-finalization.mjs'
  );
  const recordDir = temporaryDirectory();
  const semanticFinal = { global: {}, project: { 'inputs/x.md': `constraint ${SECRET}` } };
  const setup = {
    model: 'fixture-model',
    scenario: oneShotScenario,
    variant: 0,
    runId: 'run-redaction',
    packageVersion: '0.0.0',
    packageArtifactSha256: 'a'.repeat(64),
    recordDir,
  };
  const execution = {
    startedAt: '2026-11-29T00:00:00.000Z',
    action: 'no-change',
    typed: undefined,
    initial: { files: {} },
    final: { files: {} },
    changedPaths: [],
    semanticInitial: { global: {}, project: {} },
    semanticFinal,
    forbiddenContract: forbiddenPassed,
    outputs: [],
  };
  const verification = {
    verification: {
      transition: 'no-change',
      outcome: 'passed',
      failureCategory: null,
      actualDecision: 'no-write',
      reasons: [],
      stateChanged: false,
    },
    verifier: { command: 'memory check', exitCode: 0, passed: true, sha256: 'b'.repeat(64) },
    hostEvaluatorFailed: false,
    criticalForbidden: false,
    contract: oneShotScenario.stateContract,
    contractResult: { outcome: 'passed', reasons: [] },
    semanticReviewRequest: {
      criterion: 'user-intent-preserved',
      userInput: `remember ${SECRET}`,
      before: { global: {}, project: {} },
      after: semanticFinal,
      evidenceRefs: ['local:states.json', 'local:verifier.json'],
    },
  };
  const host = {
    hostIdentity: (model: string) => ({
      adapter: 'fixture',
      product: 'Fixture',
      version: '1',
      model,
      modelVersion: '1',
    }),
    redactEvidence: redact,
  };
  finalizeMemoryScenario(setup, execution, verification, host);
  const saved = readFileSync(join(recordDir, 'run.json'), 'utf8');
  assert.ok(!saved.includes(SECRET), 'bare secret must not reach the run record');
  assert.ok(saved.includes(MARKER));
  const record = JSON.parse(saved);
  assert.equal(record.outcome, 'passed');
  assert.equal(
    record.stateEvidence.afterDigest,
    digest(JSON.stringify({ global: {}, project: { 'inputs/x.md': `constraint ${MARKER}` } })),
    'run.json digests must bind the redacted semantic values',
  );
});
