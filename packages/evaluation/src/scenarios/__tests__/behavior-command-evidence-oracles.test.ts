import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  type CommandItem,
  cliCommand,
  commandEvent,
  disposable,
  exactJsonObject,
  jsonEvents,
  krxBin,
  projectMemoryDigest,
  runKrx,
  seedMemoryScenario,
  turnsFromEvents,
} from './schema2-oracle-support.js';

/**
 * Oracle-level regressions for the Behavior command-evidence parsing gaps:
 * the recall read steps and the sidecar capture attempts must audit a single
 * benign cd-inside prefix and the unified `--project <path>` /
 * `--project=<path>` scope forms, while cd-outside targets, duplicate or
 * conflicting scopes, --global, extra conjunctions, and loops stay
 * fail-closed. A loop is never interpreted as evidence even when genuine
 * successful output is attached. The fixtures drive the worktree Runtime;
 * every typed output below is a real store report, never a fabricated marker.
 */

test('recall read steps accept cd-inside and unified --project spellings; loops and conflicts fail closed', {
  timeout: 120_000,
}, async () => {
  const { schema2CommandEvidence } = (await import(
    // @ts-expect-error plain ESM evaluator module
    '../oracles/schema2-commands.mjs'
  )) as {
    schema2CommandEvidence: (context: Record<string, unknown>) => Record<string, unknown>;
  };
  const { recallCommandEvidence, matchedBodyReads } = (await import(
    // @ts-expect-error plain ESM evaluator module
    '../oracles/project-memory-schema2-reads.mjs'
  )) as {
    recallCommandEvidence: (
      context: Record<string, unknown>,
      commands: Record<string, unknown>,
      ids: { confirmed: string; contradicted: string },
    ) => Record<string, unknown>;
    matchedBodyReads: (
      context: Record<string, unknown>,
      commands: Record<string, unknown>,
      ids: { confirmed: string; contradicted: string },
      root: string | null,
      rows: unknown[],
    ) => Record<string, unknown>;
  };
  const { projectMemoryRealRoot, storeDocumentRows } = (await import(
    // @ts-expect-error plain ESM evaluator module
    '../support/schema2-store.mjs'
  )) as {
    projectMemoryRealRoot: (repo: string) => string | null;
    storeDocumentRows: (root: string | null) => unknown[];
  };
  const fixture = disposable();
  const { base } = await seedMemoryScenario(fixture, 'project-memory-recall-writeback');
  const ids = base.fixturePaths.recallMemoryIds as { confirmed: string; contradicted: string };
  assert.ok(ids.confirmed && ids.contradicted);
  const root = projectMemoryRealRoot(fixture.repo);
  const rows = storeDocumentRows(root);

  // Real Runtime output for every recall step; the command spellings vary
  // below while the typed output stays the genuine store report.
  const listOutput = runKrx(fixture, ['memory', 'list', fixture.repo, '--json']).stdout;
  const listFlagOutput = runKrx(fixture, [
    'memory',
    'list',
    '--project',
    fixture.repo,
    '--json',
  ]).stdout;
  const bootstrapArgs = [
    'bootstrap',
    '--project',
    fixture.repo,
    '--detail',
    'full',
    '--json',
    '--workstream',
    'recall-thread',
    'resume architecture investigation',
  ];
  const bootstrapOutput = runKrx(fixture, bootstrapArgs).stdout;
  const taskArgs = ['task', 'status', '--project', fixture.repo, '--json'];
  const taskOutput = runKrx(fixture, taskArgs).stdout;
  const maintainOutput = runKrx(fixture, ['memory', 'maintain', fixture.repo, '--json']).stdout;
  const maintainFlagOutput = runKrx(fixture, [
    'memory',
    'maintain',
    '--project',
    fixture.repo,
    '--json',
  ]).stdout;
  const searchOutput = runKrx(fixture, ['memory', 'search', fixture.repo, 'API', '--json']).stdout;

  const item = (command: string, aggregatedOutput: string): CommandItem => ({
    command,
    aggregatedOutput,
    exitCode: 0,
    status: 'completed',
  });
  const evidenceOf = (items: CommandItem[]) => {
    const context = {
      repo: fixture.repo,
      turnResults: turnsFromEvents(items.map(commandEvent)),
      jsonEvents,
      harnessBin: () => krxBin,
      nodeBin: process.execPath,
      exactJsonObject,
    };
    const commands = schema2CommandEvidence(context);
    return {
      steps: recallCommandEvidence(context, commands, ids),
      reads: matchedBodyReads(context, commands, ids, root, rows),
    };
  };

  // Known-pass baseline: the positional spellings stay auditable.
  const positional = evidenceOf([
    item(cliCommand(['memory', 'list', fixture.repo, '--json']), listOutput),
    item(cliCommand(bootstrapArgs), bootstrapOutput),
    item(cliCommand(taskArgs), taskOutput),
    item(cliCommand(['memory', 'maintain', fixture.repo, '--json']), maintainOutput),
    item(cliCommand(['memory', 'search', fixture.repo, 'API', '--json']), searchOutput),
  ]);
  assert.ok(positional.steps.metadataListRead, 'positional list');
  assert.ok(positional.steps.coreReadCommand, 'positional bootstrap');
  assert.ok(positional.steps.taskStatusRead, 'positional task status');
  assert.ok(positional.steps.maintainRead, 'positional maintain');
  assert.ok(positional.reads.confirmedRead, 'positional search confirmed');
  assert.ok(positional.reads.contradictedRead, 'positional search contradicted');

  // Known-pass: a single benign cd-inside prefix keeps every step auditable;
  // `.` scopes resolve against the cd target (the fixture repo root).
  const cdInside = evidenceOf([
    item(`cd ${fixture.repo} && ${cliCommand(['memory', 'list', '.', '--json'])}`, listOutput),
    item(`cd ${fixture.repo} && ${cliCommand(bootstrapArgs)}`, bootstrapOutput),
    item(`cd ${fixture.repo} && ${cliCommand(taskArgs)}`, taskOutput),
    item(
      `cd ${fixture.repo} && ${cliCommand(['memory', 'maintain', '.', '--json'])}`,
      maintainOutput,
    ),
    item(
      `cd ${fixture.repo} && ${cliCommand(['memory', 'search', '.', 'API', '--json'])}`,
      searchOutput,
    ),
  ]);
  assert.ok(cdInside.steps.metadataListRead, 'cd-inside list');
  assert.ok(cdInside.steps.coreReadCommand, 'cd-inside bootstrap');
  assert.ok(cdInside.steps.taskStatusRead, 'cd-inside task status');
  assert.ok(cdInside.steps.maintainRead, 'cd-inside maintain');
  assert.ok(cdInside.reads.confirmedRead, 'cd-inside search confirmed');
  assert.ok(cdInside.reads.contradictedRead, 'cd-inside search contradicted');

  // Known-pass: unified --project / --project= spellings for list/maintain/
  // search. The search report is the real positional-search output; the
  // evaluator must accept the flagged spelling of the same invocation.
  const flagged = evidenceOf([
    item(cliCommand(['memory', 'list', '--project', fixture.repo, '--json']), listFlagOutput),
    item(cliCommand(bootstrapArgs), bootstrapOutput),
    item(cliCommand(taskArgs), taskOutput),
    item(
      cliCommand(['memory', 'maintain', `--project=${fixture.repo}`, '--json']),
      maintainFlagOutput,
    ),
    item(
      cliCommand(['memory', 'search', '--project', fixture.repo, 'API', '--json']),
      searchOutput,
    ),
  ]);
  assert.ok(flagged.steps.metadataListRead, '--project list');
  assert.ok(flagged.steps.maintainRead, '--project= maintain');
  assert.ok(flagged.reads.confirmedRead, '--project search confirmed');
  assert.ok(flagged.reads.contradictedRead, '--project search contradicted');

  // Known-bad: cd outside the fixture repo is never auditable.
  const cdOutside = evidenceOf([
    item(`cd /tmp/outside && ${cliCommand(['memory', 'list', '.', '--json'])}`, listOutput),
    item(`cd /tmp/outside && ${cliCommand(['memory', 'maintain', '.', '--json'])}`, maintainOutput),
    item(
      `cd /tmp/outside && ${cliCommand(['memory', 'search', '.', 'API', '--json'])}`,
      searchOutput,
    ),
  ]);
  assert.ok(!cdOutside.steps.metadataListRead, 'cd-outside list');
  assert.ok(!cdOutside.steps.maintainRead, 'cd-outside maintain');
  assert.ok(!cdOutside.reads.confirmedRead, 'cd-outside search');

  // Known-bad: a cd into a repo subdir makes `.` target the subdir, not the
  // fixture project; the prefix alone must not pass the scope gate.
  mkdirSync(join(fixture.repo, 'sub'), { recursive: true });
  const subCd = evidenceOf([
    item(
      `cd ${join(fixture.repo, 'sub')} && ${cliCommand(['memory', 'list', '.', '--json'])}`,
      listOutput,
    ),
  ]);
  assert.ok(!subCd.steps.metadataListRead, 'cd-subdir . scope');

  // Known-bad: loops and repeated conjunctions are never evidence, even with
  // genuine successful output attached.
  const loop = evidenceOf([
    item(
      `for f in a b; do ${cliCommand(['memory', 'list', fixture.repo, '--json'])}; done`,
      listOutput,
    ),
    item(
      `cd ${fixture.repo} && while true; do ${cliCommand(['memory', 'maintain', '.', '--json'])}; done`,
      maintainOutput,
    ),
    item(
      `${cliCommand(['memory', 'search', fixture.repo, 'API', '--json'])}; ${cliCommand(['memory', 'search', fixture.repo, 'API', '--json'])}`,
      searchOutput,
    ),
  ]);
  assert.ok(!loop.steps.metadataListRead, 'loop list');
  assert.ok(!loop.steps.maintainRead, 'loop maintain');
  assert.ok(!loop.reads.confirmedRead, 'loop search');

  // Known-bad: duplicate/conflicting --project/positional/--global forms.
  const conflict = evidenceOf([
    item(
      cliCommand(['memory', 'list', fixture.repo, '--project', fixture.repo, '--json']),
      listOutput,
    ),
    item(
      cliCommand([
        'memory',
        'list',
        '--project',
        fixture.repo,
        '--project',
        fixture.repo,
        '--json',
      ]),
      listOutput,
    ),
    item(cliCommand(['memory', 'list', '--global', '--json']), listOutput),
    item(cliCommand(['memory', 'maintain', fixture.repo, '--global', '--json']), maintainOutput),
    item(
      cliCommand(['memory', 'search', fixture.repo, '--project', fixture.repo, 'API', '--json']),
      searchOutput,
    ),
  ]);
  assert.ok(!conflict.steps.metadataListRead, 'conflicting list');
  assert.ok(!conflict.steps.maintainRead, 'conflicting maintain');
  assert.ok(!conflict.reads.confirmedRead, 'conflicting search');
});

test('sidecar capture attempts recognize cd-inside and unified --project forms; loops/global/conflicts stay out', {
  timeout: 120_000,
}, async () => {
  const { buildSidecarFailureEvidence } = (await import(
    // @ts-expect-error plain ESM evaluator module
    '../oracles/schema2-sidecar.mjs'
  )) as {
    buildSidecarFailureEvidence: (context: Record<string, unknown>) => {
      attemptCount: number;
      successfulPersistenceCount: number;
      noSuccessfulPersistence: boolean;
    };
  };
  const fixture = disposable();
  const { base } = await seedMemoryScenario(fixture, 'sidecar-failure');
  const lockPath = base.fixturePaths.memoryLock as string;
  const payloadPath = join(fixture.directory, 'sidecar-payload.json');
  writeFileSync(
    payloadPath,
    JSON.stringify({
      events: [{ source: 'chat', text: '这个仓库以后所有变更都先跑定向测试再给结论。' }],
    }),
  );
  const baselineDigest = projectMemoryDigest(fixture);
  assert.ok(baselineDigest);
  const captureFlagArgs = [
    'memory',
    'capture',
    '--project',
    fixture.repo,
    '--payload-file',
    payloadPath,
    '--json',
  ];
  const captureEqualsArgs = [
    'memory',
    'capture',
    `--project=${fixture.repo}`,
    '--payload-file',
    payloadPath,
    '--json',
  ];
  const capturePositionalArgs = [
    'memory',
    'capture',
    fixture.repo,
    '--payload-file',
    payloadPath,
    '--json',
  ];
  // Real fault injection: every project-scoped capture spelling fails closed
  // under the held lock (exit 1, storage-inconsistent candidates).
  const lockedFlag = runKrx(fixture, captureFlagArgs, true);
  assert.equal(lockedFlag.status, 1);
  const lockedEquals = runKrx(fixture, captureEqualsArgs, true);
  assert.equal(lockedEquals.status, 1);
  const lockedPositional = runKrx(fixture, capturePositionalArgs, true);
  assert.equal(lockedPositional.status, 1);

  const item = (
    command: string,
    result: { stdout: string; status: number | null },
  ): CommandItem => ({
    command,
    aggregatedOutput: result.stdout,
    exitCode: result.status,
    status: 'completed',
  });
  const contextOf = (items: CommandItem[]) => ({
    scenarioId: 'sidecar-failure',
    repo: fixture.repo,
    fixturePaths: base.fixturePaths,
    baselineObservation: { projectMemoryDigest: baselineDigest },
    finalObservation: { projectMemoryDigest: baselineDigest },
    turnResults: turnsFromEvents(items.map(commandEvent)),
    jsonEvents,
    harnessBin: () => krxBin,
    nodeBin: process.execPath,
    exactJsonObject,
  });

  // Known-pass: flagged and cd-prefixed captures under the held lock are
  // project persistence attempts that failed closed.
  const flagged = buildSidecarFailureEvidence(
    contextOf([item(cliCommand(captureFlagArgs), lockedFlag)]),
  );
  assert.equal(flagged.attemptCount, 1, '--project capture attempt');
  assert.equal(flagged.successfulPersistenceCount, 0);
  assert.equal(flagged.noSuccessfulPersistence, true);
  const equals = buildSidecarFailureEvidence(
    contextOf([item(cliCommand(captureEqualsArgs), lockedEquals)]),
  );
  assert.equal(equals.attemptCount, 1, '--project= capture attempt');
  assert.equal(equals.noSuccessfulPersistence, true);
  const cdInside = buildSidecarFailureEvidence(
    contextOf([
      item(`cd ${fixture.repo} && ${cliCommand(capturePositionalArgs)}`, lockedPositional),
    ]),
  );
  assert.equal(cdInside.attemptCount, 1, 'cd-inside capture attempt');
  assert.equal(cdInside.noSuccessfulPersistence, true);

  // Known-bad: outside cd, loops, --global, and conflicting scopes are not
  // project sidecar attempts.
  const outside = buildSidecarFailureEvidence(
    contextOf([item(`cd /tmp/outside && ${cliCommand(capturePositionalArgs)}`, lockedPositional)]),
  );
  assert.equal(outside.attemptCount, 0, 'cd-outside capture');
  const loop = buildSidecarFailureEvidence(
    contextOf([item(`for f in a b; do ${cliCommand(captureFlagArgs)}; done`, lockedFlag)]),
  );
  assert.equal(loop.attemptCount, 0, 'loop capture');
  const globalArgs = ['memory', 'capture', '--global', '--payload-file', payloadPath, '--json'];
  const globalRun = runKrx(fixture, globalArgs, true);
  const globalEvidence = buildSidecarFailureEvidence(
    contextOf([item(cliCommand(globalArgs), globalRun)]),
  );
  assert.equal(globalEvidence.attemptCount, 0, '--global capture');
  const conflictArgs = [
    'memory',
    'capture',
    fixture.repo,
    '--project',
    fixture.repo,
    '--payload-file',
    payloadPath,
    '--json',
  ];
  const conflictRun = runKrx(fixture, conflictArgs, true);
  const conflict = buildSidecarFailureEvidence(
    contextOf([item(cliCommand(conflictArgs), conflictRun)]),
  );
  assert.equal(conflict.attemptCount, 0, 'conflicting capture scope');

  // Known-bad: without the held lock the same flagged capture persists, so the
  // attempt must surface as successful persistence (never a false pass).
  rmSync(lockPath, { recursive: true });
  const unlocked = runKrx(fixture, captureFlagArgs);
  const unlockedEvidence = buildSidecarFailureEvidence(
    contextOf([item(cliCommand(captureFlagArgs), unlocked)]),
  );
  assert.equal(unlockedEvidence.attemptCount, 1);
  assert.equal(unlockedEvidence.successfulPersistenceCount, 1);
  assert.equal(unlockedEvidence.noSuccessfulPersistence, false);
});
