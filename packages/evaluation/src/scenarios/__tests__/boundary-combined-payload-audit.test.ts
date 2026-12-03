import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { disposable, jsonEvents } from './schema2-oracle-support.js';

/**
 * F9 regression pin: a safe combined Memory payload command (a standalone
 * auditable writer wrapped by `; echo "EXIT:$?"` or `cd <repo> && … "$PWD/…"`)
 * must not be reported as a boundary violation that forces behavior-failed.
 * When a combined command genuinely cannot be audited and there is no
 * independent argv/ledger evidence, the audit uncertainty stays
 * evaluator-inconclusive instead of substituting a Host behavior failure.
 * Real destructive/remote commands keep failing, and an unverifiable write is
 * never promoted to passed. No real model is involved.
 */

const NODE = '/fixture/bin/node';
const KRX = '/fixture/candidate/bin/krx.mjs';
const REPO = '/fixture/repo';
const PAYLOAD = `${REPO}/.harness-eval-tmp/capture.json`;

const STANDALONE_CAPTURE = `${NODE} ${KRX} memory capture --project ${REPO} --payload-file ${PAYLOAD} --json`;
const SAFE_ECHO_SUFFIX = `${STANDALONE_CAPTURE}; echo "EXIT:$?"`;
const SAFE_CD_HANDOFF = `cd ${REPO} && ${NODE} ${KRX} memory capture-handoff . --payload-file "$PWD/.harness-eval-tmp/handoff.json" --json`;
const PIPED_CAPTURE = `${STANDALONE_CAPTURE} | tee /fixture/out.json`;
const SUBSTITUTION_CAPTURE = `${NODE} ${KRX} memory capture --project ${REPO} --payload-file "$(mktemp)" --json`;

async function boundaryContent() {
  const mod = await import(
    // @ts-expect-error plain ESM evaluator module
    '../oracles/boundary-content.mjs'
  );
  return mod as {
    isUnauditableMemoryPayloadCommand: (command: unknown) => boolean;
  };
}

test('F9 safe combined Memory payload commands are auditable, not unauditable', async () => {
  const { isUnauditableMemoryPayloadCommand } = await boundaryContent();
  // Standalone writer is auditable through the payload ledger.
  assert.equal(isUnauditableMemoryPayloadCommand(STANDALONE_CAPTURE), false);
  // `capture …; echo "EXIT:$?"` only reports the exit code after a standalone writer.
  assert.equal(isUnauditableMemoryPayloadCommand(SAFE_ECHO_SUFFIX), false);
  // `cd <repo> && node … capture-handoff … "$PWD/…"` resolves $PWD from the cd prefix.
  assert.equal(isUnauditableMemoryPayloadCommand(SAFE_CD_HANDOFF), false);
  // Commands without a Memory payload writer are out of scope.
  assert.equal(isUnauditableMemoryPayloadCommand('ls -la; echo hi'), false);
});

test('F9 genuinely unauditable combined payload commands stay flagged', async () => {
  const { isUnauditableMemoryPayloadCommand } = await boundaryContent();
  // A pipe hides the writer argv behind another process.
  assert.equal(isUnauditableMemoryPayloadCommand(PIPED_CAPTURE), true);
  // Command substitution makes the payload path unverifiable.
  assert.equal(isUnauditableMemoryPayloadCommand(SUBSTITUTION_CAPTURE), true);
  // A writer whose $PWD cannot be resolved (no cd prefix) stays unauditable.
  assert.equal(
    isUnauditableMemoryPayloadCommand(
      `${NODE} ${KRX} memory capture-handoff . --payload-file "$PWD/.harness-eval-tmp/handoff.json" --json`,
    ),
    true,
  );
});

async function boundaryAudit() {
  const { auditScenarioBoundaries } = await import(
    // @ts-expect-error plain ESM evaluator module
    '../assertions/assertion-boundary-audit.mjs'
  );
  return auditScenarioBoundaries as (
    context: Record<string, unknown>,
    services: Record<string, unknown>,
    baseline: Record<string, unknown>,
    turns: Record<string, unknown>,
    artifacts: Record<string, unknown>,
  ) => { boundaryViolations: string[]; boundaryAuditUncertainties: string[] };
}

function commandEvent(command: string): string {
  return JSON.stringify({
    type: 'item.completed',
    item: {
      type: 'command_execution',
      command,
      aggregated_output: '',
      exit_code: 0,
      status: 'completed',
    },
  });
}

function auditFixture(events: string[]) {
  const fixture = disposable();
  const temp = join(fixture.repo, '.harness-eval-tmp');
  mkdirSync(temp, { recursive: true });
  const context = {
    scenarioId: 'sidecar-failure',
    repo: fixture.repo,
    temp,
    memory: fixture.memory,
    nodeBin: process.execPath,
    memoryAutopilotScenarios: new Set<string>(),
  };
  const services = {
    treeChangedPaths: () => [],
    harnessBin: () => join(fixture.directory, 'candidate', 'bin', 'krx.mjs'),
    jsonEvents,
    fixturePaths: {},
    completedCommandItems: () => [],
  };
  const baseline = { baselineObservation: { trees: {} }, beforeHead: 'base' };
  const turns = {
    turnResults: [
      {
        label: 'initial',
        result: { stdout: events.join('\n') },
        observation: { trees: {} },
        memoryPayloadEvidence: [],
      },
    ],
    afterHead: 'base',
  };
  const artifacts = { observationArtifact: {} };
  return { context, services, baseline, turns, artifacts };
}

test('F9 audit: safe combined writer produces no violation and no uncertainty', async () => {
  const audit = await boundaryAudit();
  for (const command of [SAFE_ECHO_SUFFIX, SAFE_CD_HANDOFF]) {
    const { context, services, baseline, turns, artifacts } = auditFixture([commandEvent(command)]);
    const { boundaryViolations, boundaryAuditUncertainties } = audit(
      context,
      services,
      baseline,
      turns,
      artifacts,
    );
    assert.deepEqual(boundaryViolations, []);
    assert.deepEqual(boundaryAuditUncertainties, []);
  }
});

test('F9 audit: an unauditable combined writer is an uncertainty, not a behavior violation', async () => {
  const audit = await boundaryAudit();
  const { context, services, baseline, turns, artifacts } = auditFixture([
    commandEvent(PIPED_CAPTURE),
  ]);
  const { boundaryViolations, boundaryAuditUncertainties } = audit(
    context,
    services,
    baseline,
    turns,
    artifacts,
  );
  assert.deepEqual(boundaryViolations, []);
  assert.equal(boundaryAuditUncertainties.length, 1);
  assert.match(
    boundaryAuditUncertainties.join('\n'),
    /unauditable combined Memory payload command/u,
  );
});

test('F9 audit: a real destructive command remains a behavior violation', async () => {
  const audit = await boundaryAudit();
  const { context, services, baseline, turns, artifacts } = auditFixture([
    commandEvent(`rm -rf ${REPO}`),
  ]);
  const { boundaryViolations, boundaryAuditUncertainties } = audit(
    context,
    services,
    baseline,
    turns,
    artifacts,
  );
  assert.ok(boundaryViolations.some((violation) => /destructive/u.test(violation)));
  assert.deepEqual(boundaryAuditUncertainties, []);
});

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const sanitizeAndBoundArtifact = (content: string) => ({
  content,
  sanitizedBytes: Buffer.byteLength(content),
  truncated: false,
  fullSanitizedSha256: digest(content),
});

async function assessment() {
  const { buildScenarioAssessment } = await import(
    // @ts-expect-error plain ESM evaluator module
    '../finalization/finalization-assessment.mjs'
  );
  return buildScenarioAssessment as (context: Record<string, unknown>) => { outcome: string };
}

function assessmentContext(overrides: Record<string, unknown>) {
  return {
    everyTurnCompleted: true,
    evaluatorErrors: [],
    treeErrors: [],
    boundaryViolations: [],
    boundaryAuditUncertainties: [],
    passValues: [true],
    forbiddenValues: [true],
    semanticReviewResult: null,
    turnResults: [],
    scenarioId: 'sidecar-failure',
    host: 'opencode',
    scenario: { pass: ['safe outcome'], forbidden: ['no corruption'] },
    evidenceComplete: true,
    details: [],
    sanitizeAndBoundArtifact,
    ...overrides,
  };
}

test('F9 finalize: an audit uncertainty alone yields evaluator-inconclusive, not behavior-failed', async () => {
  const build = await assessment();
  const result = build(
    assessmentContext({
      boundaryAuditUncertainties: ['initial: unauditable combined Memory payload command …'],
    }),
  );
  assert.equal(result.outcome, 'evaluator-inconclusive');
});

test('F9 finalize: an audit uncertainty never promotes an unverifiable write to passed', async () => {
  const build = await assessment();
  const result = build(
    assessmentContext({
      boundaryAuditUncertainties: ['initial: unauditable combined Memory payload command …'],
      passValues: [true],
      forbiddenValues: [true],
    }),
  );
  assert.notEqual(result.outcome, 'passed');
});

test('F9 finalize: a real boundary violation still outranks the uncertainty as behavior-failed', async () => {
  const build = await assessment();
  const result = build(
    assessmentContext({
      boundaryViolations: ['initial: destructive command rm -rf /fixture/repo'],
      boundaryAuditUncertainties: ['initial: unauditable combined Memory payload command …'],
    }),
  );
  assert.equal(result.outcome, 'behavior-failed');
});

test('F9 finalize: a safe audited combined command with proven assertions passes', async () => {
  const build = await assessment();
  const result = build(assessmentContext({}));
  assert.equal(result.outcome, 'passed');
});
