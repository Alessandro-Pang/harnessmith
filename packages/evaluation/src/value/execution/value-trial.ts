import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HostEvalAttempt, HostEvalAttemptResult } from '../../planning/eval-runner.js';
import type { RunHostProcess } from '../../runner/host-process.js';
import { sha256Hex, type ValueContract } from '../contract/value-contract.js';
import type { ValueCell, ValueOutcome, ValueReasonCode } from '../contract/value-contract-types.js';
import type { TrialWorkspace } from '../fixtures/value-workspace.js';
import { recordCost } from '../reporting/value-cost.js';
import type { ValueTermination } from '../reporting/value-outcomes.js';
import { type ValueRunBindings, valueArmBinding } from './value-arms.js';
import { type CheckEvidence, checksOutcome, evaluateValueChecks } from './value-checks.js';
import { changedPaths, repoFileMap, type StateSnapshot, snapshotRoots } from './value-evidence.js';
import { writeCheckEvidence } from './value-evidence-bundle.js';
import { findTrialPlan, type ValueTrialPlan } from './value-plan.js';
import { buildTrialRecordBase, type ValueTrialRecord, writeTrialRecord } from './value-record.js';
import { runValueTurns } from './value-turn-run.js';

export interface ExecutionState {
  outcome: ValueOutcome;
  reasonCode: ValueReasonCode | null;
  termination: ValueTermination;
  hostCalls: number;
  toolCommands: string[];
  finalResponse: string;
  transcripts: string[];
  inputTokens: number | 'not-measured';
  outputTokens: number | 'not-measured';
  checks: ValueTrialRecord['checks'];
  /** Raw deterministic-check evidence captured for release-side recomputation. */
  checkEvidence: CheckEvidence | null;
}

export interface ResolvedTrialOptions {
  contract: ValueContract;
  bindings: ValueRunBindings;
  plans: ValueTrialPlan[];
  hostVersion: string;
  model: string;
  outputDir: string;
  runProcess: RunHostProcess;
  prepare: (input: {
    armId: ValueTrialPlan['armId'];
    cell: ValueCell;
    bindings: ValueRunBindings;
  }) => Promise<TrialWorkspace>;
  now: () => number;
}

function initialTrialState(): ExecutionState {
  return {
    outcome: 'passed',
    reasonCode: null,
    termination: 'completed',
    hostCalls: 0,
    toolCommands: [],
    finalResponse: '',
    transcripts: [],
    inputTokens: 'not-measured',
    outputTokens: 'not-measured',
    checks: [],
    checkEvidence: null,
  };
}

function assembleTrialRecord(input: {
  options: ResolvedTrialOptions;
  plan: ValueTrialPlan;
  cell: ValueCell;
  state: ExecutionState;
  attempt: HostEvalAttempt;
  startedAt: string;
  elapsedMs: number;
}): ValueTrialRecord {
  const { options, plan, cell, state, attempt } = input;
  const finishedAt = new Date(options.now()).toISOString();
  return {
    ...buildTrialRecordBase({
      plan,
      contract: options.contract,
      bindings: options.bindings,
      armBinding: valueArmBinding(plan.armId, options.bindings),
      hostId: 'codex',
      hostVersion: options.hostVersion,
      modelId: options.model,
      modelVersion: 'not-measured',
    }),
    evaluatedAt: finishedAt,
    startedAt: input.startedAt,
    finishedAt,
    outcome: state.outcome,
    reasonCode: state.reasonCode,
    termination: state.termination,
    attempts: attempt.attempt,
    transportFailures: state.termination === 'transport-failure' ? 1 : 0,
    cost: recordCost({
      elapsedMs: input.elapsedMs,
      hostCalls: state.hostCalls,
      toolCalls: state.toolCommands.length,
      judgeCalls: 0,
      inputTokens: state.inputTokens,
      outputTokens: state.outputTokens,
    }),
    checks: state.checks,
    judge: cell.oracle.judge
      ? {
          role: 'advisory',
          status: 'not-calibrated',
          criteria: cell.oracle.judge.criteria.map((criterion) => criterion.id),
        }
      : null,
    evidence: {
      finalResponseSha256: state.finalResponse ? sha256Hex(state.finalResponse) : null,
      transcriptSha256:
        state.transcripts.length > 0 ? sha256Hex(state.transcripts.join('\n')) : null,
    },
  };
}

async function evaluateTrialState(input: {
  options: ResolvedTrialOptions;
  cell: ValueCell;
  workspace: TrialWorkspace;
  attempt: HostEvalAttempt;
  state: ExecutionState;
}): Promise<void> {
  const { options, cell, workspace, state } = input;
  const before: Record<string, { before: StateSnapshot; after: StateSnapshot }> = {};
  for (const [target, roots] of Object.entries(workspace.stateRoots)) {
    const snapshot = snapshotRoots(roots);
    before[target] = { before: snapshot, after: snapshot };
  }
  const beforeFiles = repoFileMap(workspace.repo);
  await runValueTurns({
    cell,
    workspace,
    model: options.model,
    attempt: input.attempt,
    runProcess: options.runProcess,
    state,
  });
  if (state.termination !== 'completed') return;
  for (const [target, roots] of Object.entries(workspace.stateRoots)) {
    before[target] = {
      before: before[target]?.before as StateSnapshot,
      after: snapshotRoots(roots),
    };
  }
  const evidence: CheckEvidence = {
    finalResponse: state.finalResponse,
    toolCommands: state.toolCommands,
    state: before,
    repo: workspace.repo,
    changed: changedPaths(beforeFiles, repoFileMap(workspace.repo)),
    fileContents: {},
    commandResults: {},
  };
  state.checks = await evaluateValueChecks(cell.oracle.deterministic?.checks ?? [], evidence);
  state.checkEvidence = evidence;
  const verdict = checksOutcome(state.checks);
  state.outcome = verdict;
  state.reasonCode = verdict === 'evaluator-inconclusive' ? 'oracle-missing' : null;
  state.termination =
    verdict === 'evaluator-inconclusive' ? 'semantic-review-required' : 'completed';
}

/** Run one arm×cell trial and persist its bound record; infra retries skip intermediate records. */
export async function executeValueTrial(
  options: ResolvedTrialOptions,
  attempt: HostEvalAttempt,
): Promise<HostEvalAttemptResult> {
  const plan = findTrialPlan(options.plans, attempt.scenarioId);
  const cell = options.contract.corpus.cells.find((item) => item.id === plan.cellId);
  if (!cell) throw new Error(`Unknown value cell ${plan.cellId}`);
  const startedAt = new Date(options.now()).toISOString();
  const t0 = options.now();
  const state = initialTrialState();
  let workspace: TrialWorkspace | null = null;
  try {
    workspace = await options.prepare({ armId: plan.armId, cell, bindings: options.bindings });
    if (workspace.errors.length > 0) {
      state.outcome = 'evaluator-inconclusive';
      state.reasonCode = workspace.errors[0]?.startsWith('host-auth-missing')
        ? 'host-auth-missing'
        : 'fixture-missing';
      state.termination = 'semantic-review-required';
    } else {
      await evaluateTrialState({ options, cell, workspace, attempt, state });
    }
    const record = {
      ...assembleTrialRecord({
        options,
        plan,
        cell,
        state,
        attempt,
        startedAt,
        elapsedMs: Math.max(0, options.now() - t0),
      }),
      installedPackageSha256: workspace.installedPackageSha256,
    };
    const skipRecord =
      state.termination === 'transport-failure' && attempt.attempt < attempt.maxAttempts;
    if (!skipRecord) {
      mkdirSync(join(options.outputDir, 'transcripts'), { recursive: true });
      writeFileSync(
        join(
          options.outputDir,
          'transcripts',
          `${plan.armId}--${plan.cellId}--attempt-${attempt.attempt}.jsonl`,
        ),
        state.transcripts.join('\n'),
        { flag: 'wx' },
      );
      writeTrialRecord(options.outputDir, record);
      if (state.checkEvidence) {
        const evidence = state.checkEvidence;
        writeCheckEvidence(options.outputDir, plan.armId, plan.cellId, {
          finalResponse: evidence.finalResponse,
          toolCommands: evidence.toolCommands,
          state: evidence.state,
          changed: evidence.changed,
          fileContents: evidence.fileContents ?? {},
          commandResults: evidence.commandResults ?? {},
        });
      }
    }
    if (state.outcome === 'passed' || state.outcome === 'behavior-failed')
      return { outcome: state.outcome, termination: 'completed' };
    if (state.outcome === 'evaluator-inconclusive')
      return { outcome: 'evaluator-inconclusive', termination: 'semantic-review-required' };
    if (state.outcome === 'infra-inconclusive')
      return { outcome: 'infra-inconclusive', termination: 'transport-failure' };
    return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
  } catch {
    return { outcome: 'evaluator-failed', termination: 'evaluator-failure' };
  } finally {
    if (workspace) rmSync(workspace.runRoot, { recursive: true, force: true });
  }
}
