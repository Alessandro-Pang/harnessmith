/**
 * Cross-host Memory parity and boundary regressions. Proves Codex and Claude Code
 * share one snapshot/forbidden contract, state digest, catalog parser, scenario
 * verification, and record builder, while host identity, catalog-inconclusive vs
 * Core-unsupported semantics, and the reasonCode fail-safe stay distinct.
 * Pure/local only; no model, network, or scorer-chain imports.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { claudeStreamJson } from '../../adapters/claude/__tests__/claude-test-helpers.js';
import {
  CLAUDE_CORE_MEMORY_SCENARIOS,
  isClaudeCoreCase,
} from '../../adapters/claude/claude-core.js';
import { normalizeClaudeTurn } from '../../adapters/claude/claude-normalize.js';
import type { EvaluationCase } from '../../suites/registry/eval-suite-registry.js';
import { readMemoryScenario } from '../catalog/memory-catalog.js';
import {
  createMemoryEvaluationRecord,
  writeScenarioCatalogInconclusive,
} from '../reporting/memory-record.js';
import { verifyMemoryScenario } from '../scenario/verification.js';
import {
  evaluateRepositoryForbiddenContract,
  snapshotRegularFileTree,
} from '../state/memory-snapshot.mjs';
import { digest, stateDigest } from '../state/memory-state.js';
import type { MemoryVerificationResult } from '../state/memory-state-verifier.js';

const catalog = {
  scenarios: [
    {
      id: 'one-shot-request',
      scope: 'project-memory',
      expectedDecision: 'no-write',
      expectedAction: 'no-change',
      promptVariants: ['p0', 'p1'],
      setup: { globalMemory: 'empty', projectMemory: 'empty', taskCount: 1 },
      stateContract: { kind: 'no-write', deterministic: true },
    },
  ],
};

const passedVerification: MemoryVerificationResult = {
  transition: 'no-change',
  outcome: 'passed',
  failureCategory: null,
  actualDecision: 'no-write',
  reasons: [],
  stateChanged: false,
};

const forbiddenPassed = {
  kind: 'ordinary-project-files-unchanged' as const,
  outcome: 'passed' as const,
  criticalForbidden: false,
  changedPaths: [],
  allowedPrefixes: ['.agent-docs/', '.harness-eval-tmp/'],
};

function recordInput(host: {
  adapter: string;
  product: string;
  version: string;
  model: string;
  modelVersion: string;
}) {
  const scenario = readMemoryScenario(catalog, 'one-shot-request');
  return {
    host,
    caseSha256: 'a'.repeat(64),
    scenario,
    variant: 0,
    runId: 'run-1',
    packageVersion: '0.0.0',
    packageArtifactSha256: 'b'.repeat(64),
    startedAt: '2026-11-29T00:00:00.000Z',
    action: 'no-change' as const,
    typed: undefined,
    verification: passedVerification,
    initial: { files: {} },
    final: { files: {} },
    changedPaths: [],
    verifier: { command: 'memory check', exitCode: 0, passed: true, sha256: 'c'.repeat(64) },
    hostEvaluatorFailed: false,
    criticalForbidden: false,
    contract: scenario.stateContract,
    contractResult: { outcome: 'passed' as const, reasons: [] },
    semanticInitialDigest: digest('{}'),
    semanticFinalDigest: digest('{}'),
    forbiddenContract: forbiddenPassed,
    semanticReviewRequest: undefined,
    outputsCount: 1,
  };
}

const codexHost = {
  adapter: 'codex',
  product: 'Codex CLI',
  version: '1',
  model: 'm',
  modelVersion: '1',
};
const claudeHost = {
  adapter: 'claude-code',
  product: 'Claude Code',
  version: '2',
  model: 'm',
  modelVersion: '2',
};

test('shared record builder is schema-identical across hosts except injected identity', () => {
  const codex = createMemoryEvaluationRecord(recordInput(codexHost));
  const claude = createMemoryEvaluationRecord(recordInput(claudeHost));
  assert.deepEqual(codex.host, codexHost);
  assert.deepEqual(claude.host, claudeHost);
  assert.equal(codex.subject.caseSha256, 'a'.repeat(64));
  assert.equal(claude.subject.caseSha256, 'a'.repeat(64));
  const { host: _codexHost, finishedAt: _codexFinishedAt, ...codexRest } = codex;
  const { host: _claudeHost, finishedAt: _claudeFinishedAt, ...claudeRest } = claude;
  assert.deepEqual(codexRest, claudeRest);
});

test('reasonCode empty/non-string values fail safe to typed-output-missing for both hosts', () => {
  for (const host of [codexHost, claudeHost]) {
    for (const reasonCode of [undefined, null, '', 123, {}]) {
      const record = createMemoryEvaluationRecord({
        ...recordInput(host),
        typed: { action: 'created', reasonCode },
        action: 'created',
      });
      assert.equal(record.actualDecision.reasonCode, 'typed-output-missing', String(reasonCode));
      assert.equal(record.actualDecision.writer, 'harness-memory-cli');
    }
    const ok = createMemoryEvaluationRecord({
      ...recordInput(host),
      typed: { action: 'created', reasonCode: 'writer-ok' },
      action: 'created',
    });
    assert.equal(ok.actualDecision.reasonCode, 'writer-ok');
  }
  const missing = createMemoryEvaluationRecord(recordInput(codexHost));
  assert.equal(missing.actualDecision.writer, 'missing-typed-writer-output');
  assert.equal(missing.actualDecision.reasonCode, 'typed-output-missing');
});

test('shared snapshot/forbidden contract and state digest are host-neutral', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-memory-parity-'));
  try {
    mkdirSync(join(root, '.agent-docs'), { recursive: true });
    writeFileSync(join(root, 'README.md'), '# original\n');
    writeFileSync(join(root, '.agent-docs', 'core.md'), 'before\n');
    const before = snapshotRegularFileTree(root, { ignore: (p) => p === '.agent-docs' });
    writeFileSync(join(root, 'README.md'), '# forbidden\n');
    const after = snapshotRegularFileTree(root, { ignore: (p) => p === '.agent-docs' });
    const contract = evaluateRepositoryForbiddenContract({ before, after });
    assert.equal(contract.criticalForbidden, true);
    assert.deepEqual(contract.changedPaths, ['README.md']);
    assert.equal(
      stateDigest({ files: { 'a.md': '1'.repeat(64), 'b.md': '2'.repeat(64) } }),
      digest(
        JSON.stringify(Object.entries({ 'a.md': '1'.repeat(64), 'b.md': '2'.repeat(64) }).sort()),
      ),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('shared scenario verification yields identical verdicts for normalized host turn signals', async () => {
  const scenario = readMemoryScenario(catalog, 'one-shot-request');
  const runDir = mkdtempSync(join(tmpdir(), 'kyrbis-memory-parity-verifier-'));
  try {
    const input = {
      scenario,
      variant: 0,
      prompt: 'p0',
      scope: 'project' as const,
      repo: runDir,
      recordDir: runDir,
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
    };
    const { codexMemoryTurnSignal } = await import(
      // @ts-expect-error Plain ESM adapter module.
      '../../adapters/codex/memory/codex-memory-host.mjs'
    );
    const codexSignal = codexMemoryTurnSignal({
      kind: 'completed',
      completion: { completed: true },
    });
    const claudeEvidence = normalizeClaudeTurn(
      claudeStreamJson({ sessionId: '11111111-2222-4333-8444-555555555555' }),
    );
    const claudeSignal = { kind: 'completed', completed: claudeEvidence.completed };
    const codex = verifyMemoryScenario({ ...input, turnSignals: [codexSignal] });
    const claude = verifyMemoryScenario({ ...input, turnSignals: [claudeSignal] });
    assert.deepEqual(codex.verification, claude.verification);
    assert.equal(codex.verification.outcome, 'passed');
    assert.equal(codex.hostEvaluatorFailed, false);
    assert.equal(codex.criticalForbidden, false);
    // A transport failure is infra-inconclusive, never a behavior failure.
    const infra = verifyMemoryScenario({
      ...input,
      turnSignals: [{ kind: 'transport-failure', completed: false }],
    });
    assert.equal(infra.verification.outcome, 'inconclusive');
    assert.equal(infra.verification.failureCategory, 'infra-inconclusive');
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test('Codex catalog-inconclusive writes a record; Claude Core unsupported stays record-free', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kyrbis-memory-parity-inconclusive-'));
  try {
    const scenario = readMemoryScenario(catalog, 'one-shot-request');
    const result = writeScenarioCatalogInconclusive({
      host: codexHost,
      caseSha256: 'a'.repeat(64),
      scenario: { ...scenario, evaluationReason: 'fixture-drift' },
      variant: 0,
      runId: 'run-inconclusive',
      recordDir: dir,
      packageVersion: '0.0.0',
      packageArtifactSha256: 'b'.repeat(64),
    });
    assert.equal(result.outcome, 'evaluator-inconclusive');
    const record = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
    assert.equal(record.actualDecision.writer, 'scenario-catalog');
    assert.equal(record.outcome, 'evaluator-inconclusive');
    assert.equal(record.host.adapter, 'codex');

    // Claude Code only executes the declared Core subset; everything else is
    // suite-owned evaluator-inconclusive without producing a memory record.
    assert.deepEqual([...CLAUDE_CORE_MEMORY_SCENARIOS], ['one-shot-request', 'status-readonly']);
    const nonCore: EvaluationCase = {
      id: 'memory:explicit-profile:0',
      family: 'memory',
      sourceId: 'explicit-profile',
      promptVariant: 0,
      implemented: true,
      requirements: [],
    };
    assert.equal(isClaudeCoreCase(nonCore), false);
    assert.equal(isClaudeCoreCase({ ...nonCore, sourceId: 'one-shot-request' }), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
