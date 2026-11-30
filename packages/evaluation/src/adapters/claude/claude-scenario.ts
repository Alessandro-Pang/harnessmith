import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MemoryContractState } from '../../memory/contract/memory-contract-verifier.js';
import {
  createMemoryEvaluationRecord,
  memoryCaseSha256,
} from '../../memory/reporting/memory-record.js';
import { verifyMemoryScenario } from '../../memory/scenario/verification.js';
import {
  evaluateRepositoryForbiddenContract,
  type MemoryForbiddenContract,
  snapshotRegularFileTree,
} from '../../memory/state/memory-snapshot.mjs';
import { digest } from '../../memory/state/memory-state.js';
import type { MemoryFileState } from '../../memory/state/memory-state-verifier.js';
import type { HostEvalAttempt, HostEvalAttemptResult } from '../../planning/eval-runner.js';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import type { EvaluationCase } from '../../suites/registry/eval-suite-registry.js';
import type { HostAdapterContext } from '../host-adapter.js';
import {
  type ClaudeFixture,
  disposeClaudeFixture,
  prepareClaudeFixture,
} from './claude-fixture.js';
import { initializeClaudeFixture } from './claude-fixture-init.js';
import { classifyClaudeAttempt } from './claude-outcome.js';
import type { ClaudeCapabilityFlags, RunClaudeProcess } from './claude-transport.js';
import { type ClaudeTurnOutput, runClaudeTurns } from './claude-turns.js';
import { claudeCommandEvidence, extractClaudeTypedWriterOutput } from './claude-writer-evidence.js';

interface ClaudeScenarioStates {
  initial: MemoryFileState;
  final: MemoryFileState;
  semanticInitial: MemoryContractState;
  semanticFinal: MemoryContractState;
  forbiddenContract: MemoryForbiddenContract;
  changedPaths: string[];
}

function createClaudeRecord(input: {
  fixture: ClaudeFixture;
  context: HostAdapterContext;
  outputs: ClaudeTurnOutput[];
  startedAt: string;
  states: ClaudeScenarioStates;
  action: 'created' | 'updated' | 'unchanged' | 'no-change' | 'proposed' | 'blocked';
  typed: ReturnType<typeof extractClaudeTypedWriterOutput>;
  verified: ReturnType<typeof verifyMemoryScenario>;
}) {
  const { fixture, context, outputs, startedAt, states, action, typed, verified } = input;
  return createMemoryEvaluationRecord({
    host: {
      adapter: 'claude-code',
      product: 'Claude Code',
      version: context.hostVersion,
      model: context.model,
      modelVersion:
        outputs.find((output) => output.evidence?.model)?.evidence?.model ?? 'unspecified',
    },
    caseSha256: memoryCaseSha256(fixture.scenario.id, fixture.variant),
    scenario: fixture.scenario,
    variant: fixture.variant,
    runId: fixture.runId,
    packageVersion: fixture.packageVersion,
    packageArtifactSha256: fixture.packageArtifactSha256,
    startedAt,
    action,
    typed,
    verification: verified.verification,
    initial: states.initial,
    final: states.final,
    changedPaths: states.changedPaths,
    verifier: verified.verifier,
    hostEvaluatorFailed: verified.hostEvaluatorFailed,
    criticalForbidden: verified.criticalForbidden,
    contract: verified.contract,
    contractResult: verified.contractResult,
    semanticInitialDigest: digest(JSON.stringify(states.semanticInitial)),
    semanticFinalDigest: digest(JSON.stringify(states.semanticFinal)),
    forbiddenContract: states.forbiddenContract,
    semanticReviewRequest: verified.semanticReviewRequest,
    outputsCount: outputs.length,
  });
}

async function runClaudeCase(
  fixture: ClaudeFixture,
  input: {
    context: HostAdapterContext;
    outputDir: string;
    attempt: HostEvalAttempt;
    runProcess: RunClaudeProcess;
    capabilities: ClaudeCapabilityFlags;
  },
): Promise<HostEvalAttemptResult> {
  const { context, outputDir, attempt, runProcess, capabilities } = input;
  initializeClaudeFixture(fixture, repositoryRoot);
  if (!fixture.env) throw new Error('Claude fixture environment is not initialized');
  const env = fixture.env;
  const initial = fixture.snapshot(fixture.scope);
  const semanticInitial = fixture.semanticState();
  const repoIgnore = (path: string) => path === '.agent-docs';
  const initialRepo = snapshotRegularFileTree(fixture.repo, { ignore: repoIgnore });
  const startedAt = new Date().toISOString();
  const outputs = await runClaudeTurns({
    fixture,
    model: context.model,
    signal: attempt.signal,
    maxOutputBytes: context.maxOutputBytes,
    capabilities,
    runProcess,
  });
  const final = fixture.snapshot(fixture.scope);
  const semanticFinal = fixture.semanticState();
  const finalRepo = snapshotRegularFileTree(fixture.repo, { ignore: repoIgnore });
  const forbiddenContract = evaluateRepositoryForbiddenContract({
    before: initialRepo,
    after: finalRepo,
    allowedPrefixes: ['.agent-docs/', '.harness-eval-tmp/'],
  });
  const changedPaths = Object.keys({ ...initial.files, ...final.files })
    .filter((path) => initial.files[path] !== final.files[path])
    .sort();
  const states: ClaudeScenarioStates = {
    initial,
    final,
    semanticInitial,
    semanticFinal,
    forbiddenContract,
    changedPaths,
  };
  writeFileSync(
    join(outputDir, 'states.json'),
    JSON.stringify({ initial, final, semanticInitial, semanticFinal }, null, 2),
  );
  const typed = extractClaudeTypedWriterOutput(
    outputs.flatMap((output) => (output.evidence ? [output.evidence] : [])),
  );
  const inferredAction = changedPaths.length
    ? Object.keys(initial.files).length === 0
      ? 'created'
      : 'updated'
    : 'no-change';
  const action = typed?.action ?? inferredAction;
  const verified = verifyMemoryScenario({
    scenario: fixture.scenario,
    variant: fixture.variant,
    prompt: fixture.scenario.promptVariants[fixture.variant] ?? '',
    scope: fixture.scope,
    repo: fixture.repo,
    recordDir: fixture.recordDir,
    nodeBin: fixture.nodeBin,
    harnessBin: fixture.harnessBin,
    env,
    run: fixture.run,
    execution: { ...states, typed, action },
    turnSignals: outputs.map((output) => ({
      kind: output.capture.kind,
      completed: output.evidence?.completed === true,
    })),
    commandEvidence: outputs.flatMap((output) => claudeCommandEvidence(output.evidence)),
  });
  const record = createClaudeRecord({
    fixture,
    context,
    outputs,
    startedAt,
    states,
    action,
    typed,
    verified,
  });
  writeFileSync(join(outputDir, 'run.json'), `${JSON.stringify(record, null, 2)}\n`);
  return classifyClaudeAttempt(record.outcome, verified.hostEvaluatorFailed);
}

/** One Core memory case: shared fixture + catalog prompt + independent state oracle. */
export async function executeClaudeMemoryCase(input: {
  entry: EvaluationCase;
  attempt: HostEvalAttempt;
  context: HostAdapterContext;
  outputDir: string;
  runProcess: RunClaudeProcess;
  capabilities: ClaudeCapabilityFlags;
}): Promise<HostEvalAttemptResult> {
  const { entry, attempt, context, outputDir, runProcess, capabilities } = input;
  const fixture = prepareClaudeFixture({ entry, context, attempt, outputDir });
  try {
    return await runClaudeCase(fixture, {
      context,
      outputDir,
      attempt,
      runProcess,
      capabilities,
    });
  } catch (error) {
    if (attempt.signal.aborted) {
      return { outcome: 'infra-inconclusive', termination: 'transport-failure' };
    }
    writeFileSync(
      join(outputDir, 'process-error.json'),
      JSON.stringify({ message: error instanceof Error ? error.message : String(error) }),
      { flag: 'wx' },
    );
    return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
  } finally {
    disposeClaudeFixture(fixture);
  }
}
