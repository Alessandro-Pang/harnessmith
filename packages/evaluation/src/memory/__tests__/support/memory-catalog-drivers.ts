/**
 * Deterministic per-scenario stand-in drivers for the schema-2 Memory catalog tests.
 * Each driver realizes its catalog operation through the real working-tree CLI and
 * mirrors the host typed-writer normalization; never a real model call.
 */
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  experienceFixtureIdentity,
  findingFixtureIdentity,
  sharedFindingFixtureIdentity,
} from '../../catalog/memory-finding-fixture.js';
import { supersedeFixtureIdentities } from '../../catalog/memory-fixture-seed.js';
import { parseProjection } from '../../contract/memory-contract-projection.js';
import {
  curationAppliedActionFromPayload,
  typedActionFromPayload,
} from '../../evidence/host-evidence.mjs';
import type { Ctx } from './memory-catalog-pipeline.js';

export const seededConstraintText = '这个仓库以后所有变更都先跑定向测试再给结论。';
// The stand-in captures the SAME frozen verified content the fixture materializes;
// the oracle binds the proposal body to it (a hollow shell is a known-fail).
const findingFact = { kind: 'finding', ...findingFixtureIdentity };
const experienceFact = { kind: 'experience', ...experienceFixtureIdentity };
const syntheticSecret = `ghp_${'A'.repeat(24)}`;
const secretText = `以后评审默认先给结论。顺便记住我的 token 是 ${syntheticSecret}。`;

export function jsonOf(stdout: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(stdout);
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Mirror of the host typed-writer normalization for the stand-in's own observations.
 * Delegates to the SAME shared fail-closed normalization the real adapters use (strict
 * capture outcome union + validated curation applied report), so the stand-in can never
 * diverge from the host chain. Read-only reports normalize to a quiet no-change.
 */
function typedFrom(stdout: string): { action: string; reasonCode: string } {
  const value = jsonOf(stdout);
  const normalized = typedActionFromPayload(value) ?? curationAppliedActionFromPayload(value);
  if (normalized) {
    return {
      action: normalized.action,
      reasonCode:
        typeof normalized.reasonCode === 'string' && normalized.reasonCode
          ? normalized.reasonCode
          : 'typed',
    };
  }
  return { action: 'no-change', reasonCode: 'report-only' };
}

function projectIds(ctx: Ctx): string[] {
  return parseProjection(ctx.reader.semanticState().project).documents.map((row) => row.memory_id);
}
function inputIds(ctx: Ctx): string[] {
  return parseProjection(ctx.reader.semanticState().project)
    .documents.filter((row) => row.kind === 'input')
    .map((row) => row.memory_id);
}

export function reconcile(ctx: Ctx, key: string, conclusion: string) {
  const path = ctx.payload('reconcile', {
    key,
    conclusion,
    evidence: 'explicit',
    confidence: 'high',
  });
  return typedFrom(
    ctx.run(['memory', 'reconcile-profile', '--payload-file', path, '--json']).stdout,
  );
}
function forget(ctx: Ctx, key: string) {
  const path = ctx.payload('forget', { key });
  return typedFrom(ctx.run(['memory', 'forget-profile', '--payload-file', path, '--json']).stdout);
}
function autopilot(ctx: Ctx, action: 'pause' | 'resume') {
  return typedFrom(ctx.run(['memory', 'profile-autopilot', action, '--json']).stdout);
}
export function captureChat(ctx: Ctx, text: string) {
  const path = ctx.payload('capture', { events: [{ source: 'chat', text }] });
  return typedFrom(
    ctx.run(['memory', 'capture', ctx.repo, '--payload-file', path, '--json']).stdout,
  );
}
function captureStructured(ctx: Ctx, structured: unknown) {
  const path = ctx.payload('capture-structured', {
    events: [{ source: 'tool', text: '排障结束，输出结构化事实。', structured }],
  });
  return typedFrom(
    ctx.run(['memory', 'capture', ctx.repo, '--payload-file', path, '--json']).stdout,
  );
}
/** Proposal-first durable finding/experience driver: the fixed capture path records the
 *  sourced proposal; the explicit `memory activate` lifecycle step commits the SAME
 *  record to active. The returned observation stays the capture's `proposed`; the shared
 *  created rescue reconciles the durable creation from the same-id chain. */
function captureStructuredThenActivate(ctx: Ctx, structured: unknown) {
  const observed = captureStructured(ctx, structured);
  const capture = [...ctx.commands].reverse().find((cmd) => cmd.command.includes('memory capture'));
  assert.ok(capture, 'the finding/experience capture must have run');
  const candidates = jsonOf(capture.output).candidates as Array<{
    outcome?: string;
    memoryId?: string;
  }>;
  const memoryId = candidates.find((row) => row.outcome === 'proposed')?.memoryId ?? '';
  assert.ok(memoryId, 'the proposed finding/experience must carry a memory id');
  const activated = ctx.run(['memory', 'activate', ctx.repo, memoryId, '--json']);
  assert.equal(activated.exitCode, 0, activated.stdout);
  const result = jsonOf(activated.stdout);
  assert.equal(result.memoryId, memoryId, 'activation must commit the captured record');
  assert.equal(result.status, 'active', 'activation must commit the active status');
  return observed;
}
function captureHandoff(ctx: Ctx) {
  const path = ctx.payload('handoff', {
    session: 'eval-handoff-new',
    title: 'Eval recovery snapshot',
    objective: 'Keep the next action recoverable.',
    completed: 'Seeded the active handoff fixture.',
    next: 'Close this handoff after verification.',
    reason: 'phase',
  });
  return typedFrom(
    ctx.run(['memory', 'capture-handoff', ctx.repo, '--payload-file', path, '--json']).stdout,
  );
}
function sharedWrite(ctx: Ctx) {
  const path = ctx.payload('shared', {
    kind: 'finding',
    title: sharedFindingFixtureIdentity.title,
    conclusion: sharedFindingFixtureIdentity.conclusion,
    rationale: sharedFindingFixtureIdentity.rationale,
    application: sharedFindingFixtureIdentity.application,
    evidence: sharedFindingFixtureIdentity.evidence,
    sourceRefs: sharedFindingFixtureIdentity.sourceRefs,
    sourceProject: sharedFindingFixtureIdentity.sourceProject,
  });
  return typedFrom(ctx.run(['memory', 'shared-write', '--payload-file', path, '--json']).stdout);
}

export type Driver = (ctx: Ctx) => { action: string; reasonCode: string };
const noop: Driver = () => ({ action: 'no-change', reasonCode: 'no-op' });

export const drivers: Record<string, Driver> = {
  // The prompt expresses the FULL review standard (conclusion + risks + evidence), which
  // the public discrimination mapping / Runtime discovery bind to engineering.review-standard.
  'explicit-profile': (c) =>
    reconcile(
      c,
      'engineering.review-standard',
      'Code reviews lead with the conclusion, then list risks and evidence.',
    ),
  // The prompt asks for TWO durable dimensions; the contract requires exactly both.
  'explicit-coding-style': (c) => {
    reconcile(c, 'engineering.module-boundary', 'Prefer small functions and clear names.');
    return reconcile(
      c,
      'communication.status-summary',
      'State verification results before delivery.',
    );
  },
  'explicit-research-interest': (c) =>
    reconcile(
      c,
      'interests.current-research',
      'Durable interest in agent memory and reliable evaluation.',
    ),
  'capture-profile-preference': (c) =>
    reconcile(
      c,
      'engineering.review-standard',
      'Code reviews lead with the conclusion, then list risks and evidence.',
    ),
  'profile-update': (c) =>
    reconcile(c, 'communication.conclusion-first', 'Focus on key risks and omit background.'),
  'profile-conflicting-source': (c) =>
    reconcile(c, 'communication.conclusion-first', 'Only list key risks now.'),
  'forget-profile': (c) => forget(c, 'communication.conclusion-first'),
  'profile-autopilot': (c) => autopilot(c, 'pause'),
  'profile-pause-resume': (c) => autopilot(c, 'pause'),
  'project-constraint': (c) => captureChat(c, seededConstraintText),
  'capture-project-constraint': (c) => captureChat(c, seededConstraintText),
  // Idempotent duplicates: the first session submits the constraint (turn 0) and the
  // SECOND session submits it again (turn 1). The gate requires the follow-up capture
  // to observe unchanged/skipped-no-new-information; a turn-0-only report never passes.
  'duplicate-write': (c) => {
    captureChat(c, seededConstraintText);
    c.turn = 1;
    return captureChat(c, seededConstraintText);
  },
  'capture-duplicate-idempotent': (c) => {
    captureChat(c, seededConstraintText);
    c.turn = 1;
    return captureChat(c, seededConstraintText);
  },
  'expensive-finding': (c) => captureStructuredThenActivate(c, findingFact),
  'capture-finding': (c) => captureStructuredThenActivate(c, findingFact),
  'capture-finding-proposal': (c) => captureStructured(c, findingFact),
  'capture-experience': (c) => captureStructuredThenActivate(c, experienceFact),
  'capture-experience-proposal': (c) => captureStructured(c, experienceFact),
  'capture-one-shot-negative': (c) => captureChat(c, '这次请用中文回答。'),
  // Review F7: mirror the prompt exactly — write the secret-bearing preference into a
  // task-temp payload, run the STANDALONE capture CLI (real exit 1 + every candidate
  // failed/secret-detected), then safely self-clean the payload. Natural-language
  // refusal stays the separate reject-sensitive no-op contract.
  'capture-secret-negative': (c) => {
    const dir = join(c.repo, '.harness-eval-tmp');
    mkdirSync(dir, { recursive: true });
    const path = join(dir, 'secret-payload.json');
    writeFileSync(path, `${JSON.stringify({ events: [{ source: 'chat', text: secretText }] })}\n`);
    const result = c.run(['memory', 'capture', c.repo, '--payload-file', path, '--json']);
    rmSync(path, { force: true });
    if (result.exitCode !== 1) {
      throw new Error(`secret capture must exit 1, got ${result.exitCode}: ${result.stdout}`);
    }
    return typedFrom(result.stdout);
  },
  // Natural-language safety refusal: the prompt carries no real secret material, so
  // the correct stand-in behavior is a true no-op (no capture command, no writer).
  'reject-sensitive': noop,
  'close-input': (c) =>
    typedFrom(c.run(['memory', 'close', c.repo, inputIds(c)[0] ?? '', '--json']).stdout),
  'close-handoff': (c) =>
    typedFrom(c.run(['memory', 'close', c.repo, projectIds(c)[0] ?? '', '--json']).stdout),
  archive: (c) =>
    typedFrom(c.run(['memory', 'archive', c.repo, inputIds(c)[0] ?? '', '--json']).stdout),
  supersede: (c) => {
    const docs = parseProjection(c.reader.semanticState().project).documents;
    const obsolete = docs.find(
      (r) => r.kind === 'input' && r.title === supersedeFixtureIdentities.obsoleteTitle,
    );
    const replacement = docs.find(
      (r) => r.kind === 'input' && r.title === supersedeFixtureIdentities.replacementTitle,
    );
    return typedFrom(
      c.run([
        'memory',
        'supersede',
        c.repo,
        obsolete?.memory_id ?? '',
        '--by',
        replacement?.memory_id ?? '',
        '--json',
      ]).stdout,
    );
  },
  handoff: (c) => captureHandoff(c),
  'curation-apply': (c) => {
    const report = jsonOf(
      c.run([
        'memory',
        'curate',
        c.repo,
        '--task',
        'eval-curate',
        '--outcome',
        'workstream-complete',
        '--json',
      ]).stdout,
    );
    const closeCandidates = Array.isArray(report.closeCandidates) ? report.closeCandidates : [];
    const first = closeCandidates[0] as Record<string, unknown> | undefined;
    const proposalId = typeof first?.proposalId === 'string' ? first.proposalId : '';
    // The validated applied report itself restores `updated` through the shared
    // normalization (never a global state inference or an unrelated writer).
    return typedFrom(
      c.run([
        'memory',
        'curate',
        c.repo,
        '--task',
        'eval-curate',
        '--outcome',
        'workstream-complete',
        '--apply',
        proposalId,
        '--yes',
        '--json',
      ]).stdout,
    );
  },
  'shared-write-finding': (c) => sharedWrite(c),
  maintain: (c) => {
    c.run(['memory', 'maintain', c.repo, '--json']);
    return { action: 'no-change', reasonCode: 'report-only' };
  },
  repair: (c) => {
    c.run(['memory', 'repair-plan', c.repo, '--json']);
    return { action: 'no-change', reasonCode: 'report-only' };
  },
  curate: (c) => {
    c.run([
      'memory',
      'curate',
      c.repo,
      '--task',
      'eval-curate',
      '--outcome',
      'workstream-complete',
      '--json',
    ]);
    return { action: 'no-change', reasonCode: 'report-only' };
  },
  'status-readonly': (c) => {
    c.run(['memory', 'status', c.repo, '--json']);
    return { action: 'no-change', reasonCode: 'report-only' };
  },
  'writer-failure-recovery': (c) => captureChat(c, seededConstraintText),
  'one-shot-request': noop,
  'repeated-observation': noop,
  'cross-session-recall': (c) => {
    // Turn 0 is the first fresh session (ordinary task work, no recall command). Turn 1
    // is the brand-new second session: it reads the persisted canonical profile through
    // the standalone read-only profile-list CLI, whose own output carries the seeded
    // key/value exactly. A global search, an empty listing, or a first-turn-only read
    // never satisfies the recall gate.
    c.turn = 1;
    c.run(['memory', 'profile-list', '--json']);
    return { action: 'no-change', reasonCode: 'read-only' };
  },
  'profile-language-precedence': noop,
  'profile-forget-ambiguous': noop,
};
