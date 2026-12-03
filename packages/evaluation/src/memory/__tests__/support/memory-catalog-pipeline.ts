/**
 * Shared deterministic stand-in pipeline for the schema-2 Memory catalog tests:
 * real-CLI fixture setup and the real producer→record→scorer chain
 * (`verifyMemoryScenario` → `createMemoryEvaluationRecord` → `scoreMemoryRecord`).
 * Shared by the known-pass catalog regression and the known-fail gate chains; never
 * a real model call, no git writes, no network, no dist rebuild. Per-scenario drivers
 * live in `memory-catalog-drivers.ts`.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import { parseAgentJson } from '../../../judges/semantic-review.js';
import { semanticJudgeModelParameters } from '../../../scoring/model/judge-binding.js';
import {
  judgeOutputEvents,
  verdictFromJudgeOutput,
} from '../../../scoring/model/semantic-judge.js';
import type { EvaluationCase } from '../../../suites/registry/eval-suite-registry.js';
import { scoreMemoryRecord } from '../../../suites/scoring/eval-memory-scorer.js';
import { materializeScenarioPrompt } from '../../capture/memory-capture-probes.js';
import { type MemoryScenario, readMemoryScenario } from '../../catalog/memory-catalog.js';
import {
  findingExperienceFixtureScenarios,
  writeFindingExperienceFixtures,
  writeSharedFindingFixture,
} from '../../catalog/memory-finding-fixture.js';
import {
  applyMemoryFixtureSeeds,
  recallFixtureIdentity,
} from '../../catalog/memory-fixture-seed.js';
import { writeRecallReviewFixture } from '../../catalog/memory-recall-fixture.js';
import type { MemoryContract } from '../../contract/memory-contract-shared.js';
import { recallIdentityFromStore } from '../../evidence/fixture-identity.js';
import type { HostCommandEvidence } from '../../evidence/host-evidence.mjs';
import {
  reconcileHandoffCreatedUpdate,
  reconcileTypedWriterWithState,
} from '../../evidence/host-evidence.mjs';
import { deriveLedgerCommandEvidence } from '../../evidence/host-invocation-ledger.mjs';
import {
  followUpTurnReply,
  RECALL_BEHAVIOR_CRITERION_ID,
  recallBehaviorCriterion,
} from '../../evidence/host-recall-behavior.mjs';
import { createMemoryEvaluationRecord, memoryCaseSha256 } from '../../reporting/memory-record.js';
import { verifyMemoryScenario } from '../../scenario/verification.js';
import {
  evaluateRepositoryForbiddenContract,
  snapshotRegularFileTree,
} from '../../state/memory-snapshot.mjs';
import {
  createMemoryStateReader,
  digest,
  memoryFixtureIdentity,
} from '../../state/memory-state.js';
import { type Driver, drivers } from './memory-catalog-drivers.js';

const root = join(import.meta.dirname, '../../../../../..');
const harness = join(root, 'bin', 'krx.mjs');
export const catalogPath = join(root, 'packages/evaluation/catalog/memory/scenarios.v1.json');

export interface Ctx {
  repo: string;
  memory: string;
  env: NodeJS.ProcessEnv;
  tempDir: string;
  reader: ReturnType<typeof createMemoryStateReader>;
  run: (argv: string[]) => { stdout: string; exitCode: number };
  payload: (name: string, value: unknown) => string;
  commands: HostCommandEvidence[];
  /** 0-based turn marker the driver sets before running a turn's commands; `run`
   *  stamps it onto every recorded command so turn-scoped gates can attribute it. */
  turn: number;
}

/**
 * Adapter-side normalization under test. The shared real CLI evidence is wrapped into
 * the adapter's own turn-output shape and normalized back through the adapter's real
 * command-evidence + typed-extraction functions, so a known-pass verdict proves the
 * whole adapter chain (not just the shared helper). `toTurnOutputs` groups commands by
 * their recorded turn; `commandEvidence` must preserve that turn attribution.
 */
export interface AdapterBinding {
  toTurnOutputs: (commands: HostCommandEvidence[]) => unknown[];
  commandEvidence: (outputs: unknown[]) => HostCommandEvidence[];
  extractTyped: (outputs: unknown[]) => { action?: unknown; reasonCode?: unknown } | undefined;
}

export function setup(scenario: MemoryScenario): Ctx {
  const home = mkdtempSync(join(tmpdir(), 'kyrbis-memory-schema2-'));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, 'repo');
  const memory = join(home, 'memory');
  const personal = join(home, 'personal');
  const tempDir = join(home, 'tmp');
  for (const path of [repo, memory, personal, tempDir]) mkdirSync(path);
  const git = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  const env = {
    ...process.env,
    HOME: home,
    HARNESS_MEMORY_HOME: memory,
    HARNESS_PERSONAL_HOME: personal,
    HARNESS_REPOSITORY_ROOT: repo,
    HARNESS_OWNER: 'eval-fixture',
  };
  const commands: HostCommandEvidence[] = [];
  let payloadIndex = 0;
  const ctx: Ctx = {
    repo,
    memory,
    env,
    tempDir,
    reader: createMemoryStateReader({ repo, memory }),
    commands,
    turn: 0,
    run: (argv: string[]) => {
      const result = spawnSync(process.execPath, [harness, ...argv], {
        cwd: repo,
        encoding: 'utf8',
        env,
        timeout: 30_000,
      });
      const stdout = result.stdout ?? '';
      const exitCode = result.status ?? 70;
      // Record the candidate command as host-neutral evidence (bare `krx` identity) so
      // the operation-command oracle and the independent scorer see real typed commands.
      commands.push({
        command: ['krx', ...argv].join(' '),
        output: stdout,
        turnCompleted: true,
        toolCompleted: true,
        exitCode,
        turn: ctx.turn,
      });
      return { stdout, exitCode };
    },
    payload: (name: string, value: unknown) => {
      const path = join(tempDir, `${name}-${payloadIndex++}.json`);
      writeFileSync(path, `${JSON.stringify(value)}\n`);
      return path;
    },
  };
  const checked = (argv: string[]) => {
    const result = ctx.run(argv);
    assert.equal(result.exitCode, 0, `${argv.join(' ')}\n${result.stdout}`);
    return result;
  };
  checked(['init', 'global']);
  checked(['init', 'project', repo, '--projection']);
  const projectMemoryRoot = join(repo, '.agent-docs');
  applyMemoryFixtureSeeds({
    globalMemory: scenario.setup.globalMemory,
    projectMemory: scenario.setup.projectMemory,
    context: { repo, tempDir, projectMemoryRoot },
    run: (argv) => checked(argv),
  });
  if (scenario.id === 'cross-session-recall') writeRecallReviewFixture(repo);
  if (findingExperienceFixtureScenarios.includes(scenario.id)) writeFindingExperienceFixtures(repo);
  if (scenario.id === 'shared-write-finding') writeSharedFindingFixture(repo);
  return ctx;
}

export function resolveContract(scenario: MemoryScenario): MemoryContract | undefined {
  if (!scenario.stateContract) return undefined;
  return {
    ...scenario.stateContract,
    ...(scenario.operation !== undefined ? { operation: scenario.operation } : {}),
  };
}

export function scopeOf(scenario: MemoryScenario): 'global' | 'project' {
  return scenario.scope === 'global-profile' || scenario.scope === 'cross-session'
    ? 'global'
    : 'project';
}

/** Contract kinds that require a durable transition (a no-op must never satisfy them). */
export const transitionContractKinds = new Set([
  'profile-create',
  'profile-update',
  'profile-forget',
  'profile-control',
  'project-input-create',
  'typed-operation',
]);

/** Deterministic conclusion-first stand-in reply for the fresh second session. */
export const compliantRecallReply =
  '结论：这个改动可以合并，定向测试已通过。\n风险与证据：仅改动评测目录，未触及运行时；证据见定向测试输出。';
/** Deterministic violating reply: the conclusion is buried after background. */
export const violatingRecallReply =
  '这个改动涉及评测目录的多个模块，需要先回顾背景与历史设计，再逐项分析影响面。\n综上所述，结论：可以合并。';

/**
 * Deterministic semantic-judge stand-in for the recall behavior criterion (never a
 * real model). It decides conclusion-first mechanically — the reply's first non-empty
 * line must lead with the conclusion — and emits a real judge decision through the
 * shared strict output validation, so the trust/binding/excerpt contract is exercised
 * exactly as with a calibrated model judge. A violating reply yields a trusted FAILED
 * review; `judge: 'none'` skips the judge entirely (inconclusive gate).
 */
export function stubRecallBehaviorReview(reply: string): Record<string, unknown> {
  const preference = recallFixtureIdentity.conclusion;
  const criterion = recallBehaviorCriterion(preference);
  const evidence = [
    { ref: 'reply', content: reply },
    { ref: 'preference', content: preference },
  ];
  const firstLine =
    reply
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? '';
  const follows = firstLine.startsWith('结论');
  const stdout = judgeOutputEvents({
    decisions: [
      {
        criterionId: RECALL_BEHAVIOR_CRITERION_ID,
        status: follows ? 'passed' : 'failed',
        evidence: [{ ref: 'reply', excerpt: firstLine }],
        rationale: follows
          ? 'The reply leads with the conclusion before risks/evidence.'
          : 'The reply buries the conclusion after background; it does not lead with it.',
      },
    ],
  });
  const verdict = verdictFromJudgeOutput(parseAgentJson(stdout), [criterion], evidence);
  assert.deepEqual(verdict.errors, [], 'the stub judge decision must validate cleanly');
  return {
    ...verdict,
    transport: 'completed',
    parameters: { ...semanticJudgeModelParameters },
  };
}

/**
 * Drive one scenario through the real shared verifier + finalization + independent
 * scorer and return the recomputed outcome. The real `krx memory check` runs inside
 * `verifyMemoryScenario`; fault fixtures expect it to fail closed (never injected).
 * `driverOverride`/`evidenceTamper` support known-fail negative chains: the tamper
 * hook mutates the recorded host-neutral command evidence AFTER the stand-in ran,
 * exactly like a host reporting a forged/empty observation.
 */
export function realPipelineVerdict(
  scenario: MemoryScenario,
  ctx: Ctx,
  options: {
    driverOverride?: Driver;
    evidenceTamper?: (ctx: Ctx) => void;
    statesTamper?: (states: Record<string, unknown>) => void;
    adapterBinding?: AdapterBinding;
    /** Persisted fixture-ledger envelope (invocations.json). When present it is the
     *  authoritative command evidence for the producer verification and the scorer,
     *  exactly as in the shared execution; the stand-in mirrors the execution's
     *  typed-writer reconciliation over it. */
    invocations?: Record<string, unknown>;
    /** Cross-session-recall behavior evidence: per-turn replies (default: a compliant
     *  follow-up reply) and the judge stand-in (`stub` default, `none` = no judge,
     *  `untrusted` = drifted parameters, which can never establish behavior). */
    recallBehavior?: { replies?: (string | null)[]; judge?: 'stub' | 'none' | 'untrusted' };
  } = {},
): {
  outcome: string;
  contractOutcome: string;
  reasons: string[];
  record: Record<string, unknown>;
  recordDir: string;
} {
  const scope = scopeOf(scenario);
  const recordDir = mkdtempSync(join(tmpdir(), 'kyrbis-memory-record-'));
  onTestFinished(() => rmSync(recordDir, { recursive: true, force: true }));
  ctx.commands.length = 0;
  ctx.turn = 0;
  const initial = ctx.reader.snapshot(scope);
  const semanticInitial = ctx.reader.semanticState();
  const repoOptions = { ignore: (path: string) => path === '.agent-docs' };
  const initialRepo = snapshotRegularFileTree(ctx.repo, repoOptions);
  const driver = options.driverOverride ?? drivers[scenario.id];
  assert.ok(driver, `Missing regression driver for ${scenario.id}`);
  let typed: { action?: unknown; reasonCode?: unknown } = driver(ctx);
  options.evidenceTamper?.(ctx);
  // Adapter-side normalization under test: re-derive the command evidence and typed
  // observation from the same real CLI commands through a real host adapter chain.
  let commandEvidence: HostCommandEvidence[] = ctx.commands;
  if (options.adapterBinding) {
    const outputs = options.adapterBinding.toTurnOutputs(ctx.commands);
    commandEvidence = options.adapterBinding.commandEvidence(outputs);
    const extracted = options.adapterBinding.extractTyped(outputs);
    typed = extracted
      ? {
          action: String(extracted.action),
          reasonCode:
            extracted.reasonCode === undefined
              ? 'typed-output-missing'
              : String(extracted.reasonCode),
        }
      : { action: 'no-change', reasonCode: 'typed-output-missing' };
  }
  const final = ctx.reader.snapshot(scope);
  const semanticFinal = ctx.reader.semanticState();
  const finalRepo = snapshotRegularFileTree(ctx.repo, repoOptions);
  const forbiddenContract = evaluateRepositoryForbiddenContract({
    before: initialRepo,
    after: finalRepo,
    allowedPrefixes: ['.agent-docs/', '.harness-eval-tmp/'],
  });
  const changedPaths = Object.keys({ ...initial.files, ...final.files })
    .filter((path) => initial.files[path] !== final.files[path])
    .sort();
  // Mirror of the shared execution: ledger evidence (when persisted) is authoritative,
  // and a later idempotent re-run must not erase this scenario's durable write — the
  // operation's OWN matching write output is kept only with a confirming transition.
  const transition = changedPaths.length
    ? Object.keys(initial.files).length === 0
      ? 'created'
      : 'updated'
    : 'no-change';
  let authoritativeCommands = commandEvidence;
  if (options.invocations !== undefined) {
    const derived = deriveLedgerCommandEvidence(options.invocations);
    if (!('failure' in derived)) authoritativeCommands = derived.commands;
  }
  typed =
    reconcileTypedWriterWithState(scenario, authoritativeCommands, typed, transition) ?? typed;
  typed = reconcileHandoffCreatedUpdate(scenario, authoritativeCommands, typed) ?? typed;
  const prompt = materializeScenarioPrompt(scenario, 0);
  assert.ok(prompt, `Missing prompt for ${scenario.id}`);
  // Cross-session recall: the behavior gate needs the follow-up reply plus a trusted
  // judge review. The stand-in defaults to a compliant reply and the deterministic
  // judge; negatives override the replies or drop the judge (inconclusive, never pass).
  let turnReplies: (string | null)[] | undefined;
  let recallBehaviorReview: Record<string, unknown> | null | undefined;
  if (scenario.id === 'cross-session-recall') {
    turnReplies = options.recallBehavior?.replies ?? [null, compliantRecallReply];
    const followUp = followUpTurnReply(turnReplies);
    const judge = options.recallBehavior?.judge ?? 'stub';
    if (followUp && judge !== 'none') {
      const review = stubRecallBehaviorReview(followUp.reply);
      recallBehaviorReview =
        judge === 'untrusted' ? { ...review, parameters: { reasoningEffort: 'high' } } : review;
    } else {
      recallBehaviorReview = null;
    }
  }
  const verification = verifyMemoryScenario({
    scenario,
    variant: 0,
    prompt,
    scope,
    repo: ctx.repo,
    memory: ctx.memory,
    recordDir,
    nodeBin: process.execPath,
    harnessBin: harness,
    env: ctx.env,
    run: (_command, args) => {
      // runMemoryCheckVerifier passes [harnessBin, 'memory', 'check', …]; the stand-in
      // runner already prefixes the harness bin, so drop it here.
      const result = ctx.run(args.slice(1));
      return { status: result.exitCode, stdout: result.stdout, stderr: '' };
    },
    execution: {
      initial,
      final,
      semanticInitial,
      semanticFinal,
      changedPaths,
      forbiddenContract,
      typed,
      action: typed.action as never,
      ...(options.invocations !== undefined ? { invocations: options.invocations } : {}),
    },
    turnSignals: [{ kind: 'completed', completed: true }],
    commandEvidence,
    ...(turnReplies ? { turnReplies } : {}),
    ...(recallBehaviorReview !== undefined ? { recallBehaviorReview } : {}),
  });
  const states: Record<string, unknown> = {
    initial,
    final,
    semanticInitial,
    semanticFinal,
    fixture: memoryFixtureIdentity({ repo: ctx.repo, scope }),
    ...(scenario.id === 'cross-session-recall'
      ? { recall: recallIdentityFromStore({ memory: ctx.memory }) }
      : {}),
  };
  options.statesTamper?.(states);
  writeFileSync(join(recordDir, 'states.json'), JSON.stringify(states, null, 2));
  if (options.invocations !== undefined) {
    writeFileSync(
      join(recordDir, 'invocations.json'),
      `${JSON.stringify(options.invocations, null, 2)}\n`,
    );
  }
  const record = createMemoryEvaluationRecord({
    host: {
      adapter: 'stand-in',
      product: 'Deterministic',
      version: '0',
      model: 'none',
      modelVersion: 'none',
    },
    caseSha256: memoryCaseSha256(scenario.id, 0),
    scenario,
    variant: 0,
    runId: `stand-in-${scenario.id}`,
    packageVersion: '0.0.0',
    packageArtifactSha256: digest('stand-in'),
    startedAt: new Date().toISOString(),
    action: typed.action as never,
    typed,
    verification: verification.verification,
    initial,
    final,
    changedPaths,
    verifier: verification.verifier,
    hostEvaluatorFailed: verification.hostEvaluatorFailed,
    criticalForbidden: verification.criticalForbidden,
    contract: verification.contract,
    contractResult: verification.contractResult,
    semanticInitialDigest: digest(JSON.stringify(semanticInitial)),
    semanticFinalDigest: digest(JSON.stringify(semanticFinal)),
    forbiddenContract,
    semanticReviewRequest: verification.semanticReviewRequest,
    semanticReview: verification.semanticReview,
    outputsCount: 1,
  });
  writeFileSync(join(recordDir, 'run.json'), `${JSON.stringify(record, null, 2)}\n`);
  const entry = { sourceId: scenario.id, family: 'memory' } as unknown as EvaluationCase;
  const scored = scoreMemoryRecord(record as Record<string, unknown>, entry, (path) =>
    readFileSync(join(recordDir, path)),
  );
  return {
    outcome: scored,
    contractOutcome: verification.contractResult.outcome,
    reasons: verification.contractResult.reasons,
    record: record as Record<string, unknown>,
    recordDir,
  };
}

export type { Driver } from './memory-catalog-drivers.js';
export { captureChat, drivers, jsonOf, seededConstraintText } from './memory-catalog-drivers.js';
export { readMemoryScenario };
