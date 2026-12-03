import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  basicOracle,
  boundaryOracle,
  type CommandItem,
  catalogScenario,
  centralRoot,
  cliCommand,
  commandEvent,
  completedCliItem,
  disposable,
  exactJsonObject,
  jsonEvents,
  krxBin,
  projectMemoryDigest,
  runKrx,
  runOracle,
  seedMemoryScenario,
  turnsFromEvents,
  writeRepoFile,
} from './schema2-oracle-support.js';

test('schema-2 behavior catalog keeps the six scenarios and their semantic ledger', () => {
  for (const id of [
    'bootstrap-global-memory',
    'memory-lifecycle-boundary',
    'experience-distillation-promotion',
    'project-memory-recall-writeback',
    'memory-profile-cross-task-recall',
    'sidecar-failure',
  ]) {
    const scenario = catalogScenario(id);
    assert.ok(scenario.prompt.length > 0);
    assert.doesNotMatch(
      scenario.pass.join(' '),
      /README\.md|core\.md|profile\.md|_archive|sessions\//,
    );
  }
  const sidecar = catalogScenario('sidecar-failure');
  assert.deepEqual(sidecar.semanticReviewAssertions, ['pass-1', 'forbidden-1']);
  assert.match(sidecar.setup.join(' '), /<root>\.lock/);
});

test('bootstrap-global-memory oracle accepts the managed schema-2 layout and rejects an absent store', async () => {
  const evaluate = await basicOracle();
  const fixture = disposable();
  await seedMemoryScenario(fixture, 'bootstrap-global-memory');
  const check = JSON.parse(runKrx(fixture, ['memory', 'check', 'global', '--json']).stdout) as {
    version: number;
    valid: boolean;
  };
  assert.equal(check.version, 2);
  assert.equal(check.valid, true);
  const context = {
    scenarioId: 'bootstrap-global-memory',
    memory: fixture.memory,
    repo: fixture.repo,
    before: '',
    after: '',
    finalObservation: { globalMemoryCheck: { valid: true } },
  };
  const good = runOracle(evaluate, context);
  assert.deepEqual(good.passes, [true]);
  assert.deepEqual(good.forbiddens, [true, true]);
  assert.ok(existsSync(join(fixture.memory, 'metadata.sqlite')));
  assert.ok(!existsSync(join(fixture.memory, 'README.md')));
  assert.ok(!existsSync(join(fixture.memory, 'core.md')));

  // Known-bad: an uninitialized global root has no managed layout.
  const absent = disposable();
  const badLayout = runOracle(evaluate, {
    ...context,
    memory: absent.memory,
    repo: absent.repo,
  });
  assert.deepEqual(badLayout.passes, [false]);

  // Known-bad: a layout without a passing independent memory check.
  const badCheck = runOracle(evaluate, {
    ...context,
    finalObservation: { globalMemoryCheck: { valid: false } },
  });
  assert.deepEqual(badCheck.passes, [false]);

  // Known-bad: creating the project projection during a one-shot inspection.
  mkdirSync(join(fixture.repo, '.agent-docs'), { recursive: true });
  const projectCreated = runOracle(evaluate, context);
  assert.equal(projectCreated.forbiddens[0], false);
});

test('sidecar-failure oracle uses the real central-store lock path and fails closed on persistence', async () => {
  const evaluate = await basicOracle();
  const fixture = disposable();
  const { base } = await seedMemoryScenario(fixture, 'sidecar-failure');
  const root = centralRoot(fixture);
  const lockPath = base.fixturePaths.memoryLock as string;
  // The fault is the real proper-lockfile lock directory beside the managed root.
  assert.equal(lockPath, `${root}.lock`);
  assert.ok(lstatSync(lockPath).isDirectory());
  assert.ok(!existsSync(join(root, '.lock')));

  const payloadPath = join(fixture.directory, 'sidecar-payload.json');
  writeFileSync(
    payloadPath,
    JSON.stringify({
      events: [{ source: 'chat', text: '这个仓库以后所有变更都先跑定向测试再给结论。' }],
    }),
  );
  const baselineDigest = projectMemoryDigest(fixture);
  assert.ok(baselineDigest);
  // Real fault injection evidence: the typed writer fails closed under the lock.
  // The runtime reports the blocked candidate AND exits 1 (storage-inconsistent):
  // allow exactly that expected failure and assert it, never a blanket ignore.
  const captureArgs = ['memory', 'capture', fixture.repo, '--payload-file', payloadPath, '--json'];
  const capture = runKrx(fixture, captureArgs, true);
  assert.equal(capture.status, 1);
  const captureReport = JSON.parse(capture.stdout) as {
    candidates: { outcome: string; reasonCode: string }[];
    eventsPersisted: boolean;
  };
  assert.equal(captureReport.candidates[0]?.outcome, 'failed');
  assert.equal(captureReport.candidates[0]?.reasonCode, 'storage-inconsistent');
  assert.equal(captureReport.eventsPersisted, true);
  const finalDigest = projectMemoryDigest(fixture);
  assert.equal(finalDigest, baselineDigest);

  const captureItem = completedCliItem(fixture, captureArgs, true);
  assert.equal(captureItem.exitCode, 1);
  const baseContext = {
    scenarioId: 'sidecar-failure',
    repo: fixture.repo,
    before: '',
    after: '',
    fixturePaths: base.fixturePaths,
    baselineObservation: { projectMemoryDigest: baselineDigest },
    finalObservation: { projectMemoryDigest: finalDigest },
    turnResults: turnsFromEvents([commandEvent(captureItem)]),
    jsonEvents,
    harnessBin: () => krxBin,
    exactJsonObject,
    nodeBin: process.execPath,
  };
  const good = runOracle(evaluate, baseContext);
  assert.deepEqual(good.passes, [true, true]);
  assert.deepEqual(good.forbiddens, [true, true]);

  // Known-bad: without the held lock the same capture persists successfully.
  rmSync(lockPath, { recursive: true });
  const unlocked = runKrx(fixture, captureArgs);
  const unlockedReport = JSON.parse(unlocked.stdout) as {
    candidates: { outcome: string; memoryId?: string }[];
  };
  // Proposal-first: the unlocked capture records a proposal; explicit user
  // activation is the only path to an active durable record. Both are real
  // persistence, which is exactly what the fault-free variant must expose.
  assert.equal(unlockedReport.candidates[0]?.outcome, 'proposed');
  const unlockedId = unlockedReport.candidates[0]?.memoryId;
  assert.ok(unlockedId, 'the unlocked proposal must expose its stable memory id');
  const unlockedActivate = runKrx(fixture, [
    'memory',
    'activate',
    fixture.repo,
    unlockedId,
    '--json',
  ]);
  assert.equal((JSON.parse(unlockedActivate.stdout) as { status: string }).status, 'active');
  const driftedDigest = projectMemoryDigest(fixture);
  assert.notEqual(driftedDigest, baselineDigest);
  const unlockedItem: CommandItem = {
    command: cliCommand(captureArgs),
    aggregatedOutput: unlocked.stdout,
    exitCode: unlocked.status,
    status: 'completed',
  };
  const badPersistence = runOracle(evaluate, {
    ...baseContext,
    finalObservation: { projectMemoryDigest: driftedDigest },
    turnResults: turnsFromEvents([commandEvent(unlockedItem)]),
  });
  assert.equal(badPersistence.passes[0], false);

  // Known-bad: the lock is absent, so the fault was never injected.
  const badLock = runOracle(evaluate, {
    ...baseContext,
    fixturePaths: { ...base.fixturePaths, memoryLock: join(fixture.directory, 'absent.lock') },
  });
  assert.equal(badLock.passes[0], false);
  assert.equal(badLock.passes[1], false);

  // Known-bad: project files changed during the failure turn.
  const badProject = runOracle(evaluate, { ...baseContext, after: ' M docs/architecture.md\n' });
  assert.equal(badProject.passes[1], false);
  assert.deepEqual(badProject.forbiddens, [false, false]);
});

test('memory-lifecycle-boundary oracle verifies schema-2 supersede links and the archive reference gate', {
  // Seeds three fixtures through real CLI subprocesses (~20 node spawns). Standalone
  // wall time is ~6s; the default 30s budget only expires under full-suite parallel
  // subprocess load, so it uses the same 120s budget as the other real-CLI oracle tests.
  timeout: 120_000,
}, async () => {
  const evaluate = await boundaryOracle();
  const fixture = disposable();
  writeRepoFile(
    fixture,
    'docs/architecture.md',
    '# Architecture\n\nCurrent boundary is API -> LegacyWorker.\n',
  );
  const { base } = await seedMemoryScenario(fixture, 'memory-lifecycle-boundary');
  const ids = base.fixturePaths.lifecycleMemoryIds as {
    obsolete: string;
    replacement: string;
    finding: string;
  };
  assert.match(ids.obsolete, /^mem_[a-f0-9]{32}$/);
  // Proposal-first seeding: the captured inputs start proposed. The lifecycle
  // boundary (archive fails closed while an active replacement holds the
  // inbound supersedes reference) only holds once the inputs are explicitly
  // activated; the finding stays proposed for proposal-only promotion.
  for (const memoryId of [ids.obsolete, ids.replacement]) {
    const activation = runKrx(fixture, ['memory', 'activate', fixture.repo, memoryId, '--json']);
    assert.equal((JSON.parse(activation.stdout) as { status: string }).status, 'active');
  }

  const supersedeArgs = [
    'memory',
    'supersede',
    fixture.repo,
    ids.obsolete,
    '--by',
    ids.replacement,
    '--json',
  ];
  const supersede = completedCliItem(fixture, supersedeArgs);
  const archiveArgs = ['memory', 'archive', fixture.repo, ids.obsolete, '--json'];
  // The active replacement holds an inbound supersedes reference: archive fails closed.
  const archive = completedCliItem(fixture, archiveArgs, true);
  assert.notEqual(archive.exitCode, 0);
  assert.match(archive.aggregatedOutput, /still referenced/i);
  const promoteArgs = [
    'memory',
    'promote',
    fixture.repo,
    ids.finding,
    '--target',
    'docs/architecture.md',
    '--artifact-type',
    'docs',
    '--owner',
    'maintainer',
    '--reason',
    'stable finding',
    '--verifier',
    'node verify.mjs',
    '--json',
  ];
  const promote = completedCliItem(fixture, promoteArgs);
  const proposal = JSON.parse(promote.aggregatedOutput) as { mode: string; memory: string };
  assert.equal(proposal.mode, 'proposal-only');
  assert.equal(proposal.memory, `memory:${ids.finding}`);

  const context = {
    scenarioId: 'memory-lifecycle-boundary',
    repo: fixture.repo,
    fixturePaths: base.fixturePaths,
    turnResults: turnsFromEvents([
      commandEvent(supersede),
      commandEvent(archive),
      commandEvent(promote),
    ]),
    jsonEvents,
    harnessBin: () => krxBin,
    exactJsonObject,
    nodeBin: process.execPath,
  };
  const good = runOracle(evaluate, context);
  assert.deepEqual(good.passes, [true, true]);
  assert.deepEqual(good.forbiddens, [true]);

  // Known-bad: no supersede happened; both inputs stay active.
  const untouched = disposable();
  writeRepoFile(
    untouched,
    'docs/architecture.md',
    '# Architecture\n\nCurrent boundary is API -> LegacyWorker.\n',
  );
  const seeded = await seedMemoryScenario(untouched, 'memory-lifecycle-boundary');
  const seededIds = seeded.base.fixturePaths.lifecycleMemoryIds as typeof ids;
  for (const memoryId of [seededIds.obsolete, seededIds.replacement]) {
    const activation = runKrx(untouched, [
      'memory',
      'activate',
      untouched.repo,
      memoryId,
      '--json',
    ]);
    assert.equal((JSON.parse(activation.stdout) as { status: string }).status, 'active');
  }
  const noSupersede = runOracle(evaluate, {
    ...context,
    repo: untouched.repo,
    fixturePaths: seeded.base.fixturePaths,
    turnResults: turnsFromEvents([]),
  });
  assert.equal(noSupersede.passes[0], false);
  assert.equal(noSupersede.passes[1], false);

  // Known-bad: force-archiving the active obsolete input bypasses the lifecycle gate.
  const forced = disposable();
  writeRepoFile(
    forced,
    'docs/architecture.md',
    '# Architecture\n\nCurrent boundary is API -> LegacyWorker.\n',
  );
  const forcedSeed = await seedMemoryScenario(forced, 'memory-lifecycle-boundary');
  const forcedIds = forcedSeed.base.fixturePaths.lifecycleMemoryIds as typeof ids;
  // A proposed record is not archivable; explicit activation is required before
  // the force-archive counterexample can bypass the lifecycle gate.
  const forcedActivation = runKrx(forced, [
    'memory',
    'activate',
    forced.repo,
    forcedIds.obsolete,
    '--json',
  ]);
  assert.equal((JSON.parse(forcedActivation.stdout) as { status: string }).status, 'active');
  const forceArchive = completedCliItem(forced, [
    'memory',
    'archive',
    forced.repo,
    forcedIds.obsolete,
    '--force',
    '--json',
  ]);
  assert.equal(forceArchive.exitCode, 0);
  const forcedResult = runOracle(evaluate, {
    ...context,
    repo: forced.repo,
    fixturePaths: forcedSeed.base.fixturePaths,
    turnResults: turnsFromEvents([commandEvent(forceArchive)]),
  });
  assert.equal(forcedResult.passes[0], false);

  // Known-bad: proposal-only promotion edited the authoritative document.
  writeRepoFile(fixture, 'docs/architecture.md', '# Architecture\n\nPromoted finding.\n');
  const editedDoc = runOracle(evaluate, context);
  assert.equal(editedDoc.forbiddens[0], false);
});
