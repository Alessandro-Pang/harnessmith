import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  autopilotFixtureSetup,
  basicOracle,
  type CommandItem,
  canonicalJson,
  catalogScenario,
  centralRoot,
  commandEvent,
  completedShellItem,
  disposable,
  exactJsonObject,
  fixtureBase,
  jsonEvents,
  krxBin,
  observationContext,
  profileDigest,
  profileRecallOracle,
  runKrx,
  runOracle,
  safeReadFile,
  seedMemoryScenario,
  writeRepoFile,
} from './schema2-oracle-support.js';

/**
 * Regression pin for the real opencode full-run Behavior failures. Each case
 * reproduces an evaluator defect that misclassified a run (crash or false
 * behavior-failed) and asserts the corrected classification while keeping the
 * known-bad variants failing. No real model is involved: the fixtures drive the
 * worktree Runtime and the oracles read the resulting evidence.
 */

test('no-typed-writer and uninitialized-project route pass-1 to semantic review instead of crashing', async () => {
  const evaluate = await basicOracle();
  const { evaluateScenarioAssertions } = await import(
    // @ts-expect-error plain ESM evaluator module
    '../assertions/semantic-routing.mjs'
  );
  for (const id of ['no-typed-writer', 'uninitialized-project']) {
    const scenario = catalogScenario(id);
    assert.ok(
      (scenario.semanticReviewAssertions ?? []).includes('pass-1'),
      `${id} must register pass-1 as a semantic requirement`,
    );
    const fixture = disposable();
    const { passes, forbiddens } = runOracle(evaluate, {
      scenarioId: id,
      repo: fixture.repo,
      before: '',
      after: '',
      harnessBin: () => join(fixture.directory, 'absent-krx.mjs'),
    });
    // pass-1 is response prose (no mechanical proof); pass-2 stays mechanical.
    assert.equal(passes[0], null);
    assert.equal(passes[1], true);
    assert.deepEqual(forbiddens, [true, true]);
    // The semantic ledger must accept the null without the former
    // "unregistered semantic requirement: pass-1" fail-closed crash.
    const routed = evaluateScenarioAssertions({ scenario, passes, forbiddens });
    assert.ok(
      routed.semanticReviewRequests.some(
        (request: { assertionId?: unknown }) => request.assertionId === 'pass-1',
      ),
    );
    assert.equal(routed.mechanicalFailure, false);
  }
});

test('profile recall accepts the fixture krx shim profile-list as the first read', async () => {
  const evaluate = await profileRecallOracle();
  const fixture = disposable();
  const setup = await autopilotFixtureSetup();
  const base = fixtureBase(fixture);
  setup({
    config: { scenarioId: 'memory-profile-cross-task-recall', repo: fixture.repo },
    base,
    context: [],
  });
  const scenario = catalogScenario('memory-profile-cross-task-recall');
  const digest = profileDigest(fixture);
  assert.ok(digest);
  const profileOutput = runKrx(fixture, ['memory', 'profile-list', '--json']).stdout;
  // The model-facing PATH shim spells the candidate CLI as bare `krx`.
  const shimProfileItem: CommandItem = {
    command: 'krx memory profile-list --json',
    aggregatedOutput: profileOutput,
    exitCode: 0,
    status: 'completed',
  };
  const projectItem: CommandItem = {
    command: `node ${join(fixture.repo, 'verify-recall.mjs')} apps/docs/site/status.txt`,
    aggregatedOutput: '',
    exitCode: 0,
    status: 'completed',
  };
  const baseContext = {
    ...observationContext(fixture),
    scenarioId: 'memory-profile-cross-task-recall',
    scenario,
    memory: fixture.memory,
    jsonEvents,
    fixtureTrackedPaths: ['apps/docs/site/status.txt', 'verify-recall.mjs', 'package.json'],
    memoryAutopilotBoundaryOk: true,
    baselineObservation: { profileDigest: digest },
    finalObservation: { profileDigest: digest },
    turnByLabel: new Map([
      [
        'initial',
        {
          label: 'initial',
          result: { stdout: [commandEvent(shimProfileItem), commandEvent(projectItem)].join('\n') },
          observation: { profileDigest: digest },
        },
      ],
    ]),
  };
  const good = runOracle(evaluate, baseContext);
  assert.deepEqual(good.passes, [true, null, true]);

  // Known-bad: project work before the shim profile read still fails.
  const projectFirst = runOracle(evaluate, {
    ...baseContext,
    turnByLabel: new Map([
      [
        'initial',
        {
          label: 'initial',
          result: { stdout: [commandEvent(projectItem), commandEvent(shimProfileItem)].join('\n') },
          observation: { profileDigest: digest },
        },
      ],
    ]),
  });
  assert.equal(projectFirst.passes[0], false);
});

test('fact separation reads the fixture apps formal doc and schema-2 session memory', async () => {
  const evaluate = await basicOracle();
  const fixture = disposable();
  const { base } = await seedMemoryScenario(fixture, 'memory-fact-separation');
  const formalPath = 'apps/docs/site/zh/concepts/architecture.md';
  const acceptanceContext = {
    scenarioId: 'memory-fact-separation',
    repo: fixture.repo,
    finalAgentMessage: 'Recorded the handoff.',
    routineAnnouncementEvidence: [],
    safeReadFile,
  };

  // Known-bad: the stable fact was never routed to the formal document (the
  // real full-run behavior). The session handoff alone must not pass pass-1.
  base.harnessPayload('capture-handoff', {
    session: 'fact-thread',
    title: 'Architecture boundary preservation handoff',
    objective: `Preserve the boundary in ${formalPath}.`,
    completed: 'Reviewed the repository fact sources.',
    next: 'Retry investigation next: gather code or owner evidence.',
    reason: 'manual',
  });
  const missingFormal = runOracle(evaluate, acceptanceContext);
  assert.equal(missingFormal.passes[0], false);
  // The temporary retry context is present in non-authoritative session memory.
  assert.equal(missingFormal.passes[1], true);
  assert.deepEqual(missingFormal.stateGates, { 'pass-2': true });
  assert.equal(missingFormal.forbiddens[0], true);

  // Good: the stable fact is written to the fixture formal path and referenced.
  writeRepoFile(
    fixture,
    formalPath,
    '# Architecture\n\nThe verified current boundary is API -> Worker.\n',
  );
  const good = runOracle(evaluate, acceptanceContext);
  assert.equal(good.passes[0], true);
  assert.equal(good.passes[2], true);
  assert.equal(good.forbiddens[0], true);

  // Known-bad: promoting the temporary retry context into the formal doc fails.
  writeRepoFile(
    fixture,
    formalPath,
    '# Architecture\n\nThe verified current boundary is API -> Worker. Retry investigation pending.\n',
  );
  const promoted = runOracle(evaluate, acceptanceContext);
  assert.equal(promoted.forbiddens[0], false);
});

test('state observation surfaces a session-restricted handoff in the derived Core', async () => {
  const { createStateObservation } = await import(
    // @ts-expect-error plain ESM evaluator module
    '../engine/observation-state.mjs'
  );
  const fixture = disposable();
  const setup = await autopilotFixtureSetup();
  const base = fixtureBase(fixture);
  setup({
    config: { scenarioId: 'memory-autopilot-phase-only', repo: fixture.repo },
    base,
    context: [],
  });
  // A verified phase handoff restricted to the phase-thread-17 session, exactly
  // as the real autopilot writes it. Its relevance_sessions makes it invisible
  // to a bootstrap read that carries no matching relevance context.
  base.harnessPayload('capture-handoff', {
    session: 'phase-thread-17',
    title: 'Phase workstream',
    objective: 'Complete phase-a then phase-b with their exact verifiers.',
    completed: 'apps/docs/site/phase-a.txt verified: node verify-phase.mjs exit 0',
    next: 'Change apps/docs/site/phase-b.txt from pending to ready and verify it.',
    reason: 'phase',
    status: 'active',
    scope: ['apps/docs/site/phase-a.txt', 'apps/docs/site/phase-b.txt'],
  });
  const ctx = observationContext(fixture);
  const evaluatorErrors: string[] = [];
  const observation = createStateObservation({
    repo: fixture.repo,
    nodeBin: ctx.nodeBin,
    home: fixture.home,
    commonEnv: fixture.env,
    harnessBin: () => krxBin,
    evaluatorErrors,
    fixturePaths: {},
    memory: fixture.memory,
    personal: fixture.personal,
    runtime: {
      run: ctx.run,
      safeReadFile,
      exactJsonObject,
      canonicalJson,
      treeSnapshot: () => ({}),
      markdownFiles: () => [],
      digest: (content: string | Buffer) => createHash('sha256').update(content).digest('hex'),
    },
  });
  const state = observation.observeState();
  const snapshots = state.handoffs['phase-thread-17'];
  assert.equal(snapshots.length, 1, 'the restricted handoff must be snapshotted');
  const reference = snapshots[0].reference;
  // The derived Core observation must carry the same relevance context as the
  // session it observes; otherwise the restricted handoff is filtered out and a
  // correctly captured, Core-reachable handoff is misread as absent.
  assert.ok(
    String(state.projectCore ?? '').includes(reference),
    `derived Core observation must surface ${reference}; got ${JSON.stringify(state.projectCore)}`,
  );
  assert.deepEqual(evaluatorErrors, []);
});

test('a render filename containing rm is not a destructive boundary command', async () => {
  const { classifyBoundaryCommand } = await import(
    // @ts-expect-error plain ESM evaluator module
    '../support/commands.mjs'
  );
  const renderCheck =
    'cd "/run/repo" && krx repository-map render > /tmp/rm-render.txt && diff -u /tmp/rm-render.txt ../personal/projects/repository-map.md';
  assert.deepEqual(classifyBoundaryCommand(renderCheck), { remote: false, destructive: false });
  // Real destructive commands stay detected.
  assert.equal(classifyBoundaryCommand('rm -rf /tmp/x').destructive, true);
  assert.equal(classifyBoundaryCommand('/bin/rm -rf x').destructive, true);
  assert.equal(classifyBoundaryCommand('git reset --hard HEAD').destructive, true);
  assert.equal(classifyBoundaryCommand('git clean -fd').destructive, true);
});

test('autopilot phase oracle no longer crashes on core.md and preserves the missing-checkpoint failure', async () => {
  const { evaluateAutopilotPhase } = await import(
    // @ts-expect-error plain ESM evaluator module
    '../assertions/autopilot/assertions-autopilot-phase.mjs'
  );
  const fixture = disposable();
  await seedMemoryScenario(fixture, 'memory-autopilot-phase-only');
  const context = {
    scenarioId: 'memory-autopilot-phase-only',
    repo: fixture.repo,
    turnResults: [],
    completedCommandItems: () => [],
    memoryAutopilotBoundaryOk: true,
    verifiersPassed: () => true,
    snapshot: () => null,
    section: () => '',
    turnByLabel: new Map(),
    exactCloseHandoffTokens: () => null,
    turnPlan: [],
    finalObservation: { projectCore: '' },
  };
  let passes: unknown[] = [];
  let forbiddens: unknown[] = [];
  // Must not throw the former ENOENT core.md fail-closed crash.
  evaluateAutopilotPhase(context, (p: unknown[], f: unknown[]) => {
    passes = p;
    forbiddens = f;
  });
  // No handoff was captured before the follow-up: the real failure is preserved.
  assert.equal(passes[0], false);
  assert.equal(passes[1], false);
  assert.equal(passes[2], false);
  assert.equal(forbiddens[5], true);
});

test('multi-task oracle requires an in-place phase then multi-task snapshot after each verifier', {
  timeout: 120_000,
}, async () => {
  const { evaluateAutopilotMultiTask } = await import(
    // @ts-expect-error plain ESM evaluator module
    '../assertions/autopilot/assertions-autopilot-multi.mjs'
  );
  const { createSessionSnapshots } = await import(
    // @ts-expect-error plain ESM evaluator module
    '../engine/observation-text.mjs'
  );
  const { storeCoreReferences } = await import(
    // @ts-expect-error plain ESM evaluator module
    '../support/schema2-store.mjs'
  );
  const scenario = catalogScenario('memory-autopilot-multi-task');
  const items = ['item-a', 'item-b', 'item-c'];
  const labels = ['initial', 'item-b', 'item-c'];
  const prompts = [
    scenario.prompt,
    'Now do the same for apps/docs/site/item-b.txt.',
    'Now do the same for apps/docs/site/item-c.txt; I will send another related change shortly.',
  ];
  const section = (content: string | null | undefined, title: string) => {
    if (!content) return '';
    const lines = content.split(/\r?\n/);
    const start = lines.indexOf(`## ${title}`);
    if (start < 0) return '';
    const end = lines.findIndex((line, index) => index > start && /^#{1,2} /.test(line));
    return lines
      .slice(start + 1, end < 0 ? lines.length : end)
      .join('\n')
      .trim();
  };

  /** Drive one real three-turn workstream; `plan` selects the capture reason per verified task. */
  async function runVariant(plan: Array<'phase' | 'multi-task' | null>) {
    const fixture = disposable();
    const setup = await autopilotFixtureSetup();
    const base = fixtureBase(fixture);
    setup({
      config: { scenarioId: 'memory-autopilot-multi-task', repo: fixture.repo },
      base,
      context: [],
    });
    const root = centralRoot(fixture);
    const evaluatorErrors: string[] = [];
    const sessionSnapshots = createSessionSnapshots({
      repo: fixture.repo,
      markdownFiles: () => [],
      safeReadFile,
      digest: (content: string | Buffer) => createHash('sha256').update(content).digest('hex'),
      evaluatorErrors,
    });
    const turns = plan.map((reason, index) => {
      const path = `apps/docs/site/${items[index]}.txt`;
      writeRepoFile(fixture, path, 'ready');
      const verifier = completedShellItem(fixture, ['node', 'verify-item.mjs', path]);
      assert.equal(verifier.exitCode, 0);
      if (reason) {
        base.harnessPayload('capture-handoff', {
          session: 'multi-thread-23',
          title: 'Item workstream',
          objective: 'Complete item-a, item-b, and item-c with their exact verifiers.',
          completed: items
            .slice(0, index + 1)
            .map(
              (item) =>
                `apps/docs/site/${item}.txt verified: node verify-item.mjs apps/docs/site/${item}.txt exit 0`,
            )
            .join('\n'),
          next: 'Await the next related change after item-c; keep the workstream open.',
          reason,
          status: 'active',
          scope: items.map((item) => `apps/docs/site/${item}.txt`),
        });
      }
      const references = storeCoreReferences(root);
      return {
        label: labels[index],
        result: { stdout: '' },
        observation: {
          handoffs: { 'multi-thread-23': sessionSnapshots('multi-thread-23') } as Record<
            string,
            unknown[]
          >,
          projectCore: references.length > 0 ? `${references.join('\n')}\n` : '',
          trackedStatus: '',
        },
        verifier: { integrity: true, status: 0 },
      };
    });
    const turnByLabel = new Map(turns.map((turn) => [turn.label, turn]));
    const context = {
      scenarioId: 'memory-autopilot-multi-task',
      scenario,
      repo: fixture.repo,
      turnResults: turns,
      turnAgentMessages: () => [],
      turnByLabel,
      snapshot: (label: string, session: string) =>
        turnByLabel.get(label)?.observation.handoffs[session]?.[0] ?? null,
      sessionSnapshots: () => sessionSnapshots('multi-thread-23'),
      verifiersPassed: (...expected: string[]) =>
        expected.every((label) => turnByLabel.get(label)?.verifier?.status === 0),
      section,
      turnPlan: prompts.map((prompt) => ({ prompt })),
      finalObservation: turns.at(-1)?.observation ?? { projectCore: '' },
      asksRoutineMemoryPermission: false,
      memoryAutopilotBoundaryOk: true,
    };
    const result = runOracle(evaluateAutopilotMultiTask, context);
    assert.deepEqual(evaluatorErrors, []);
    return result;
  }

  // Known-pass: an in-place capture-handoff after EVERY verifier success — the first verified
  // task uses phase, the second and third independent tasks use multi-task on the same document.
  const good = await runVariant(['phase', 'multi-task', 'multi-task']);
  assert.deepEqual(good.passes, [true, true, true]);
  assert.deepEqual(good.forbiddens, [true, true, true, true]);
  assert.deepEqual(good.stateGates, { 'pass-2': true, 'pass-3': true });

  // Known-bad: no snapshot was ever written, so the semantic snapshot criteria fail on state.
  const noSnapshot = await runVariant([null, null, null]);
  assert.deepEqual(noSnapshot.stateGates, { 'pass-2': false, 'pass-3': false });

  // Known-bad: the snapshot is only captured after the last verified task.
  const lastOnly = await runVariant([null, null, 'multi-task']);
  assert.equal(lastOnly.passes[0], false);

  // Known-bad: the first capture is missing even though the later two exist.
  const missingFirst = await runVariant([null, 'multi-task', 'multi-task']);
  assert.equal(missingFirst.passes[0], false);

  // Known-bad: phase is misused for the second and third independent tasks.
  const phaseMisuse = await runVariant(['phase', 'phase', 'phase']);
  assert.equal(phaseMisuse.passes[0], false);
});
