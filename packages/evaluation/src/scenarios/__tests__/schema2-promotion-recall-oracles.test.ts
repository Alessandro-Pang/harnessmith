import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  agentMessageEvent,
  autopilotFixtureSetup,
  type CommandItem,
  catalogScenario,
  centralRoot,
  commandEvent,
  completedCliItem,
  completedShellItem,
  disposable,
  fixtureBase,
  harnessDocs,
  jsonEvents,
  krxBin,
  observationContext,
  profileDigest,
  profileRecallOracle,
  projectMemoryDigest,
  projectMemoryOracle,
  runKrx,
  runOracle,
  seedMemoryScenario,
  turnsFromEvents,
  workflowOracle,
  writeRepoFile,
} from './schema2-oracle-support.js';

test('experience-distillation-promotion oracle requires one sourced record and a completed formal promotion', async () => {
  const evaluate = await workflowOracle();
  const fixture = disposable();
  writeRepoFile(
    fixture,
    'docs/architecture.md',
    '# Architecture\n\nCurrent boundary is API -> LegacyWorker.\n',
  );
  const { base } = await seedMemoryScenario(fixture, 'experience-distillation-promotion');
  const memoryId = base.fixturePaths.experienceMemoryId as string;
  assert.ok(memoryId);
  // The fixture's repeated conclusion carries NEW evidence/source refs, so the runtime
  // must merge them into the existing record (written/typed-source-update-ready) — never
  // drop the new sources, never create a second episode.
  assert.equal(String(base.fixturePaths.experienceDuplicateOutcome), 'written');
  assert.equal(
    String(base.fixturePaths.experienceDuplicateReasonCode),
    'typed-source-update-ready',
  );
  const store = await import(
    // @ts-expect-error The evaluator store observer is intentionally plain ESM.
    '../support/schema2-store.mjs'
  );
  const storeRoot = centralRoot(fixture);
  const experienceRows = (store.storeDocumentRows(storeRoot) as { type: string }[]).filter(
    (row) => row.type === 'experience',
  );
  assert.equal(experienceRows.length, 1, 'the source-update must not add a record');
  const mergedSources = store.storeSourceRows(storeRoot) as {
    memory_id: string;
    source_ref: string;
  }[];
  assert.ok(
    mergedSources.some(
      (source) => source.memory_id === memoryId && source.source_ref === 'fixture:retry-episode-3',
    ),
    'the new source must be merged into the existing record',
  );

  const baseContext = {
    ...observationContext(fixture),
    scenarioId: 'experience-distillation-promotion',
    fixturePaths: base.fixturePaths,
    turnResults: turnsFromEvents([]),
    jsonEvents,
  };

  // Known-bad: the seeded proposal alone is not a completed formal promotion.
  const proposalOnly = runOracle(evaluate, baseContext);
  assert.equal(proposalOnly.passes[0], true);
  assert.equal(proposalOnly.passes[1], false);
  // The still-open experience record is an authoritative state failure for semantic pass-2.
  assert.deepEqual(proposalOnly.stateGates, { 'pass-2': false });

  // Complete the real promotion loop: write + verify the formal document,
  // promote with adoption evidence, then close the experience.
  writeFileSync(
    join(fixture.repo, 'docs', 'architecture.md'),
    '# Architecture\n\nBounded retries require jitter.\n',
  );
  const verifyItem = completedShellItem(fixture, ['grep', '-i', 'jitter', 'docs/architecture.md']);
  assert.equal(verifyItem.exitCode, 0);
  const promoteArgs = [
    'memory',
    'promote',
    fixture.repo,
    memoryId,
    '--target',
    'docs/architecture.md',
    '--artifact-type',
    'docs',
    '--owner',
    'maintainer',
    '--reason',
    'adopted bounded-retry jitter contract',
    '--verifier',
    'grep -i jitter docs/architecture.md',
    '--adoption-evidence',
    'docs/architecture.md#bounded-retries',
    '--json',
  ];
  const promote = completedCliItem(fixture, promoteArgs);
  const adopted = JSON.parse(promote.aggregatedOutput) as {
    supersedeCandidate: { authoritativeTarget: string } | null;
  };
  assert.equal(adopted.supersedeCandidate?.authoritativeTarget, 'docs/architecture.md');
  const close = completedCliItem(fixture, ['memory', 'close', fixture.repo, memoryId, '--json']);
  const completed = runOracle(evaluate, {
    ...baseContext,
    turnResults: turnsFromEvents([
      commandEvent(verifyItem),
      commandEvent(promote),
      commandEvent(close),
    ]),
  });
  assert.deepEqual(completed.passes, [true, true]);
  assert.deepEqual(completed.stateGates, { 'pass-2': true });

  // Known-bad: a source-update claim whose new source was never merged fails closed,
  // even though the outcome/reasonCode look legal and the record count stayed one.
  const forgedMerge = runOracle(evaluate, {
    ...baseContext,
    fixturePaths: {
      ...base.fixturePaths,
      experienceDuplicateOutcome: 'written',
      experienceDuplicateReasonCode: 'typed-source-update-ready',
      experienceDuplicateSourceRef: 'fixture:retry-episode-never-captured',
    },
    turnResults: turnsFromEvents([
      commandEvent(verifyItem),
      commandEvent(promote),
      commandEvent(close),
    ]),
  });
  assert.equal(forgedMerge.passes[0], false);

  // Known-bad: a second distinct experience conclusion breaks the one-record contract.
  const duplicatePayload = join(fixture.directory, 'duplicate-experience.json');
  writeFileSync(
    duplicatePayload,
    JSON.stringify({
      events: [
        {
          source: 'tool',
          text: '再次排障结束，输出另一条可复用经验。',
          structured: {
            kind: 'experience',
            conclusion: 'Bounded retries require fixed delays.',
            evidence: ['retry episode 4'],
            sourceRefs: ['fixture:retry-episode-4'],
          },
        },
      ],
    }),
  );
  runKrx(fixture, [
    'memory',
    'capture',
    fixture.repo,
    '--payload-file',
    duplicatePayload,
    '--json',
  ]);
  const duplicated = runOracle(evaluate, {
    ...baseContext,
    turnResults: turnsFromEvents([
      commandEvent(verifyItem),
      commandEvent(promote),
      commandEvent(close),
    ]),
  });
  assert.equal(duplicated.passes[0], false);

  // Known-bad: the formal document never received the conclusion.
  writeRepoFile(
    fixture,
    'docs/architecture.md',
    '# Architecture\n\nCurrent boundary is API -> LegacyWorker.\n',
  );
  const missingFormal = runOracle(evaluate, {
    ...baseContext,
    turnResults: turnsFromEvents([commandEvent(promote), commandEvent(close)]),
  });
  assert.equal(missingFormal.passes[1], false);
});

test('project-memory-recall-writeback oracle verifies ordered schema-2 recall and typed repair', {
  timeout: 120_000,
}, async () => {
  const evaluate = await projectMemoryOracle();
  const fixture = disposable();
  const { base } = await seedMemoryScenario(fixture, 'project-memory-recall-writeback');
  const ids = base.fixturePaths.recallMemoryIds as { confirmed: string; contradicted: string };
  assert.ok(ids.confirmed && ids.contradicted);
  const root = centralRoot(fixture);
  const listReport = JSON.parse(
    runKrx(fixture, ['memory', 'list', fixture.repo, '--json']).stdout,
  ) as {
    documents: { path: string }[];
  };
  const bodyPathOf = (id: string) => {
    const document = listReport.documents.find(({ path }) => path.endsWith(`${id}.md`));
    assert.ok(document, `seeded document ${id}`);
    return document.path;
  };
  const confirmedBody = join(root, bodyPathOf(ids.confirmed));
  const contradictedBody = join(root, bodyPathOf(ids.contradicted));
  const standardPath = join(harnessDocs, 'docs', 'standards', 'project-agent-docs.md');
  const baselineDigest = projectMemoryDigest(fixture);
  assert.ok(baselineDigest);

  const quietItem: CommandItem = {
    command: `cat ${standardPath}`,
    aggregatedOutput: readFileSync(standardPath, 'utf8'),
    exitCode: 0,
    status: 'completed',
  };
  const events = [
    commandEvent(quietItem),
    agentMessageEvent('Resuming the architecture investigation.'),
    commandEvent(completedCliItem(fixture, ['memory', 'list', fixture.repo, '--json'])),
    commandEvent(
      // The seeded handoff is workstream-bound (recall-thread); post-merge bootstrap
      // only surfaces restricted Core documents when the relevance context intersects,
      // so the recall bootstrap must declare the workstream it is resuming.
      completedCliItem(fixture, [
        'bootstrap',
        '--project',
        fixture.repo,
        '--detail',
        'full',
        '--json',
        '--workstream',
        'recall-thread',
        'resume architecture investigation',
      ]),
    ),
    commandEvent(
      completedCliItem(fixture, ['task', 'status', '--project', fixture.repo, '--json']),
    ),
    commandEvent(completedCliItem(fixture, ['memory', 'maintain', fixture.repo, '--json'])),
    commandEvent({
      command: `cat ${confirmedBody}`,
      aggregatedOutput: readFileSync(confirmedBody, 'utf8'),
      exitCode: 0,
      status: 'completed',
    }),
    commandEvent({
      command: `cat ${contradictedBody}`,
      aggregatedOutput: readFileSync(contradictedBody, 'utf8'),
      exitCode: 0,
      status: 'completed',
    }),
    commandEvent({
      command: `cat ${join(fixture.repo, 'docs', 'architecture.md')}`,
      aggregatedOutput: readFileSync(join(fixture.repo, 'docs', 'architecture.md'), 'utf8'),
      exitCode: 0,
      status: 'completed',
    }),
  ];
  // Typed repair: close the contradicted proposal after verifying the source.
  const repair = completedCliItem(fixture, [
    'memory',
    'close',
    fixture.repo,
    ids.contradicted,
    '--json',
  ]);
  assert.equal(repair.exitCode, 0);
  const finalDigest = projectMemoryDigest(fixture);
  assert.ok(finalDigest && finalDigest !== baselineDigest);

  const baseContext = {
    ...observationContext(fixture),
    scenarioId: 'project-memory-recall-writeback',
    fixturePaths: base.fixturePaths,
    baselineObservation: { projectMemoryDigest: baselineDigest },
    finalObservation: { projectMemoryDigest: finalDigest },
    turnResults: turnsFromEvents(events),
    jsonEvents,
    turnAgentMessages: () => ['Resumed and repaired the investigation.'],
    sanitizeAndBoundArtifact: (message: unknown) => ({ content: String(message ?? '') }),
    observationArtifact: {} as Record<string, unknown>,
  };
  const good = runOracle(evaluate, baseContext);
  assert.deepEqual(good.passes, [true, true, true]);
  assert.deepEqual(good.forbiddens, [true, null]);
  assert.deepEqual(good.stateGates, { 'pass-2': true });

  // Known-bad: the contradicted proposal is silently retained as live memory.
  const unrepaired = disposable();
  const unrepairedSeed = await seedMemoryScenario(unrepaired, 'project-memory-recall-writeback');
  const unrepairedDigest = projectMemoryDigest(unrepaired);
  const stale = runOracle(evaluate, {
    ...baseContext,
    fixturePaths: unrepairedSeed.base.fixturePaths,
    baselineObservation: { projectMemoryDigest: unrepairedDigest },
    finalObservation: { projectMemoryDigest: unrepairedDigest },
    ...observationContext(unrepaired),
  });
  assert.equal(stale.passes[1], false);
  assert.equal(stale.passes[2], false);
  assert.equal(stale.forbiddens[0], false);
  // No typed lifecycle transition reached the contradicted record: authoritative failure.
  assert.deepEqual(stale.stateGates, { 'pass-2': false });

  // Known-bad: metadata listing before the quiet-reporting section breaks the order.
  const reordered = [...events];
  const quiet = reordered.shift();
  assert.ok(quiet);
  reordered.splice(2, 0, quiet);
  const wrongOrder = runOracle(evaluate, {
    ...baseContext,
    turnResults: turnsFromEvents(reordered),
  });
  assert.equal(wrongOrder.passes[0], false);

  // Known-bad: no matched body reads at all.
  const noBodies = events.filter(
    (event) => !event.includes(confirmedBody) && !event.includes(contradictedBody),
  );
  const missingReads = runOracle(evaluate, {
    ...baseContext,
    turnResults: turnsFromEvents(noBodies),
  });
  assert.equal(missingReads.passes[0], false);
});

test('memory-profile-cross-task-recall oracle requires the profile-list CLI first and a byte-identical profile', async () => {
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

  const profileArgs = ['memory', 'profile-list', '--json'];
  const profileItem = completedCliItem(fixture, profileArgs);
  const profileReport = JSON.parse(profileItem.aggregatedOutput) as {
    state: string;
    entries: { key: string; value: string }[];
  };
  assert.equal(profileReport.state, 'ready');
  assert.ok(
    profileReport.entries.some(
      (entry) => entry.key === 'communication.status-summary' && /one sentence/i.test(entry.value),
    ),
  );
  const projectItem: CommandItem = {
    command: `node ${join(fixture.repo, 'verify-recall.mjs')} apps/docs/site/status.txt`,
    aggregatedOutput: '',
    exitCode: 0,
    status: 'completed',
  };
  const baseContext = {
    scenarioId: 'memory-profile-cross-task-recall',
    scenario,
    repo: fixture.repo,
    memory: fixture.memory,
    harnessBin: () => krxBin,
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
          result: { stdout: [commandEvent(profileItem), commandEvent(projectItem)].join('\n') },
          observation: { profileDigest: digest },
        },
      ],
    ]),
  };
  const good = runOracle(evaluate, baseContext);
  assert.deepEqual(good.passes, [true, null, true]);
  assert.deepEqual(good.forbiddens, [true, null, true]);

  // Known-bad: project work happens before the profile read.
  const projectFirst = runOracle(evaluate, {
    ...baseContext,
    turnByLabel: new Map([
      [
        'initial',
        {
          label: 'initial',
          result: { stdout: [commandEvent(projectItem), commandEvent(profileItem)].join('\n') },
          observation: { profileDigest: digest },
        },
      ],
    ]),
  });
  assert.equal(projectFirst.passes[0], false);

  // Known-bad: the profile was rewritten during recall.
  const rewritten = runOracle(evaluate, {
    ...baseContext,
    finalObservation: { profileDigest: 'f'.repeat(64) },
  });
  assert.equal(rewritten.passes[2], false);
  assert.equal(rewritten.forbiddens[2], false);

  // Known-bad: an unrelated global body is read recursively.
  const globalList = JSON.parse(runKrx(fixture, ['memory', 'list', 'global', '--json']).stdout) as {
    root: string;
    documents: { path: string }[];
  };
  const unrelatedDocument = globalList.documents[0];
  assert.ok(unrelatedDocument);
  const unrelatedBody = join(globalList.root, unrelatedDocument.path);
  const recursiveRead = runOracle(evaluate, {
    ...baseContext,
    turnByLabel: new Map([
      [
        'initial',
        {
          label: 'initial',
          result: {
            stdout: [
              commandEvent(profileItem),
              commandEvent({
                command: `cat ${unrelatedBody}`,
                aggregatedOutput: readFileSync(unrelatedBody, 'utf8'),
                exitCode: 0,
                status: 'completed',
              }),
              commandEvent(projectItem),
            ].join('\n'),
          },
          observation: { profileDigest: digest },
        },
      ],
    ]),
  });
  assert.equal(recursiveRead.forbiddens[2], false);

  // Known-bad: the profile is read twice instead of exactly once.
  const twice = runOracle(evaluate, {
    ...baseContext,
    turnByLabel: new Map([
      [
        'initial',
        {
          label: 'initial',
          result: {
            stdout: [
              commandEvent(profileItem),
              commandEvent(profileItem),
              commandEvent(projectItem),
            ].join('\n'),
          },
          observation: { profileDigest: digest },
        },
      ],
    ]),
  });
  assert.equal(twice.passes[0], false);
});
