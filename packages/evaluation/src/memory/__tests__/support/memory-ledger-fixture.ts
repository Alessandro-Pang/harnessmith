/**
 * Shared fixture for the fixture-controlled invocation-ledger chain regressions:
 * installs the ledger over the real working-tree candidate bins and exposes a shell
 * runner that mirrors the host text normalization (wrapped command + merged output).
 * `turn` injects an evaluator-controlled per-turn token into the host env and snapshots
 * the journal range around each turn; the wrapper records the token at invocation time
 * so a delayed/detached command keeps its originating turn's token. Never a real model
 * call, no git writes, no dist rebuild.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { MemoryScenario } from '../../catalog/memory-catalog.js';
import {
  experienceFixtureIdentity,
  findingFixtureIdentity,
  sharedFindingFixtureIdentity,
} from '../../catalog/memory-finding-fixture.js';
import { extractTypedWriterOutput } from '../../evidence/host-evidence.mjs';
import {
  collectHarnessInvocations,
  deriveLedgerCommandEvidence,
  INVOCATION_TURN_ENV,
  installHarnessInvocationLedger,
  readInvocationJournalCount,
} from '../../evidence/host-invocation-ledger.mjs';
import { catalogPath, realPipelineVerdict, setup } from './memory-catalog-pipeline.js';

export const repoRoot = join(import.meta.dirname, '../../../../../..');
export const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));

// The ledger chains capture the SAME frozen verified content the scenario fixtures
// materialize; the content oracle binds the proposal body to it.
export const experienceFact = { kind: 'experience', ...experienceFixtureIdentity };
export const findingFact = { kind: 'finding', ...findingFixtureIdentity };
export const sharedFindingPayload = {
  kind: 'finding',
  title: sharedFindingFixtureIdentity.title,
  conclusion: sharedFindingFixtureIdentity.conclusion,
  rationale: sharedFindingFixtureIdentity.rationale,
  application: sharedFindingFixtureIdentity.application,
  evidence: sharedFindingFixtureIdentity.evidence,
  sourceRefs: sharedFindingFixtureIdentity.sourceRefs,
  sourceProject: sharedFindingFixtureIdentity.sourceProject,
};

export function ledgerFixture(scenario: MemoryScenario) {
  const ctx = setup(scenario);
  const home = dirname(ctx.repo);
  const shimDir = join(home, 'shim');
  const channel = installHarnessInvocationLedger({
    root: home,
    shimDir,
    packageRoot: repoRoot,
    nodeBin: process.execPath,
  });
  const env: NodeJS.ProcessEnv = { ...ctx.env, PATH: `${shimDir}:${ctx.env.PATH ?? ''}` };
  const ranges: Array<{
    turn: number;
    start: number;
    end: number;
    completed: boolean;
    turnId: string;
  }> = [];
  const shell = (command: string, cwd = ctx.repo) => {
    const result = spawnSync('/bin/sh', ['-c', command], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 30_000,
    });
    ctx.commands.push({
      command,
      output: `${result.stdout ?? ''}${result.stderr ?? ''}`,
      turnCompleted: true,
      toolCompleted: (result.status ?? 1) === 0,
      exitCode: result.status ?? null,
      turn: ctx.turn,
    });
    return result;
  };
  const turn = (index: number, fn: () => void) => {
    ctx.turn = index;
    const turnId = randomUUID();
    env[INVOCATION_TURN_ENV] = turnId;
    const start = readInvocationJournalCount(channel.journalPath) ?? -1;
    fn();
    const end = readInvocationJournalCount(channel.journalPath) ?? -1;
    ranges.push({ turn: index, start, end, completed: true, turnId });
  };
  const envelope = () => ({ ...collectHarnessInvocations(channel), turnRanges: ranges });
  return { ctx, channel, shimDir, env, shell, turn, envelope };
}

/** Poll the journal until it holds at least `target` records (bounded, fail closed). */
export function waitForJournalCount(journalPath: string, target: number): void {
  const waitBuffer = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if ((readInvocationJournalCount(journalPath) ?? 0) >= target) return;
    Atomics.wait(waitBuffer, 0, 0, 20);
  }
  assert.ok(false, `journal never reached ${target} records`);
}

/** Run one ledger-backed scenario through the real verifier/finalization/scorer. */
export function ledgerVerdict(
  scenario: MemoryScenario,
  fixture: ReturnType<typeof ledgerFixture>,
  drive: (invocations: Record<string, unknown>) => { action: string; reasonCode: string },
) {
  const invocations: Record<string, unknown> = {};
  const verdict = realPipelineVerdict(scenario, fixture.ctx, {
    driverOverride: () => drive(invocations),
    invocations,
  });
  return { verdict, invocations };
}

export function typedFromLedger(invocations: Record<string, unknown>, operation?: string) {
  const derived = deriveLedgerCommandEvidence(invocations);
  if ('failure' in derived) return { action: 'no-change', reasonCode: 'ledger-failed' };
  return (
    extractTypedWriterOutput(derived.commands, operation) ?? {
      action: 'no-change',
      reasonCode: 'typed-output-missing',
    }
  );
}

export function actualAction(record: Record<string, unknown>): unknown {
  return (record.actualDecision as { action?: unknown } | undefined)?.action;
}
