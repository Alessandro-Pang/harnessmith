import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  materializeScenarioPrompt,
  redactSyntheticSecret,
} from '../../memory/capture/memory-capture-probes.js';
import { reconcileHandoffCreatedUpdate } from '../../memory/evidence/host-evidence.mjs';
import {
  createMemoryEvaluationRecord,
  memoryCaseSha256,
} from '../../memory/reporting/memory-record.js';
import { verifyMemoryScenario } from '../../memory/scenario/verification.js';
import { snapshotRegularFileTree } from '../../memory/state/memory-snapshot.mjs';
import { digest } from '../../memory/state/memory-state.js';
import type { HostEvalAttempt, HostEvalAttemptResult } from '../../planning/eval-runner.js';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import type { RunHostProcess } from '../../runner/host-process.js';
import type { EvaluationCase } from '../../suites/registry/eval-suite-registry.js';
import type { HostAdapterContext } from '../host-adapter.js';
import {
  type ClaudeFixture,
  disposeClaudeFixture,
  prepareClaudeFixture,
} from './claude-fixture.js';
import { initializeClaudeFixture } from './claude-fixture-init.js';
import { classifyClaudeAttempt } from './claude-outcome.js';
import { claudeEvidenceRedaction, reviewClaudeRecall } from './claude-recall-review.js';
import { type ClaudeScenarioStates, captureClaudeFinalStates } from './claude-scenario-states.js';
import type { ClaudeCapabilityFlags, RunClaudeProcess } from './claude-transport.js';
import { type ClaudeTurnOutput, runClaudeTurns } from './claude-turns.js';
import { claudeCommandEvidence, extractClaudeTypedWriterOutput } from './claude-writer-evidence.js';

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
    semanticReview: verified.semanticReview,
    outputsCount: outputs.length,
  });
}

/** Typed observation + command evidence for one Claude case: the shared handoff
 *  created→same-id-updated reconciliation applies exactly as in the shared pipeline. */
function resolveClaudeTypedObservation(
  fixture: ClaudeFixture,
  outputs: ClaudeTurnOutput[],
  initial: { files: Record<string, string> },
  changedPaths: string[],
) {
  const commandEvidence = outputs.flatMap((output, turn) =>
    claudeCommandEvidence(output.evidence).map((evidence) => ({ ...evidence, turn })),
  );
  const typed = reconcileHandoffCreatedUpdate(
    fixture.scenario,
    commandEvidence,
    extractClaudeTypedWriterOutput(
      outputs.flatMap((output) => (output.evidence ? [output.evidence] : [])),
    ),
  ) as ReturnType<typeof extractClaudeTypedWriterOutput>;
  const inferredAction = changedPaths.length
    ? Object.keys(initial.files).length === 0
      ? 'created'
      : 'updated'
    : 'no-change';
  const action = typed?.action ?? inferredAction;
  return { commandEvidence, typed, action };
}

async function runClaudeCase(
  fixture: ClaudeFixture,
  input: {
    context: HostAdapterContext;
    outputDir: string;
    attempt: HostEvalAttempt;
    runProcess: RunClaudeProcess;
    runJudgeProcess?: RunHostProcess;
    capabilities: ClaudeCapabilityFlags;
  },
): Promise<HostEvalAttemptResult> {
  const { context, outputDir, attempt, runProcess, runJudgeProcess, capabilities } = input;
  initializeClaudeFixture(fixture, repositoryRoot);
  if (!fixture.env) throw new Error('Claude fixture environment is not initialized');
  const env = fixture.env;
  const initial = fixture.snapshot(fixture.scope);
  const semanticInitial = fixture.semanticState();
  const initialRepo = snapshotRegularFileTree(fixture.repo, {
    ignore: (path) => path === '.agent-docs',
  });
  const startedAt = new Date().toISOString();
  const outputs = await runClaudeTurns({
    fixture,
    model: context.model,
    signal: attempt.signal,
    maxOutputBytes: context.maxOutputBytes,
    capabilities,
    runProcess,
  });
  const states = captureClaudeFinalStates({
    fixture,
    outputDir,
    initial,
    semanticInitial,
    initialRepo,
  });
  const { changedPaths } = states;
  const { commandEvidence, typed, action } = resolveClaudeTypedObservation(
    fixture,
    outputs,
    initial,
    changedPaths,
  );
  // Production recall behavior review: normalize/redact the final replies and run
  // the trusted semantic judge inside the attempt budget. A missing/untrusted judge
  // keeps the behavior gate inconclusive (never a search-only pass). The same
  // forwarded-secret redaction covers every shared evidence sink.
  const claudeRedaction = claudeEvidenceRedaction(env);
  const redactEvidence = (text: string) => redactSyntheticSecret(claudeRedaction(text));
  const review = await reviewClaudeRecall({
    scenario: fixture.scenario,
    repo: fixture.repo,
    recordDir: fixture.recordDir,
    model: context.model,
    outputs,
    env,
    signal: attempt.signal,
    ...(runJudgeProcess ? { runJudgeProcess } : {}),
  });
  const verified = verifyMemoryScenario({
    scenario: fixture.scenario,
    variant: fixture.variant,
    prompt: materializeScenarioPrompt(fixture.scenario, fixture.variant),
    scope: fixture.scope,
    repo: fixture.repo,
    memory: fixture.memory,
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
    commandEvidence,
    turnReplies: review.turnReplies,
    recallBehaviorReview: review.recallBehaviorReview,
    redactEvidence,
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
  /** Injectable semantic-judge transport; tests never call a judge model. The
   *  shared strict judge orchestration (prompt/validation/parameters) still runs. */
  runJudgeProcess?: RunHostProcess;
  capabilities: ClaudeCapabilityFlags;
}): Promise<HostEvalAttemptResult> {
  const { entry, attempt, context, outputDir, runProcess, runJudgeProcess, capabilities } = input;
  const fixture = prepareClaudeFixture({ entry, context, attempt, outputDir });
  try {
    return await runClaudeCase(fixture, {
      context,
      outputDir,
      attempt,
      runProcess,
      ...(runJudgeProcess ? { runJudgeProcess } : {}),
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
