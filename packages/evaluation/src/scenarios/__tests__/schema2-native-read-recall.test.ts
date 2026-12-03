import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import {
  agentMessageEvent,
  type CommandItem,
  centralRoot,
  commandEvent,
  completedCliItem,
  disposable,
  harnessDocs,
  hostReadOutput,
  jsonEvents,
  nativeReadEvent,
  observationContext,
  projectMemoryDigest,
  projectMemoryOracle,
  runKrx,
  runOracle,
  seedMemoryScenario,
  turnsFromEvents,
} from './schema2-oracle-support.js';

/**
 * Native-read regression for the schema-2 project-memory recall oracle.
 *
 * Real evidence: opencode-full-final-20261202-174217 / suite-evidence-2 /
 * behavior--project-memory-recall-writeback / attempt-1 /
 * opencode-project-memory-recall-writeback-20261202175100-c893bbb5.
 * The real OpenCode host read the quiet standard, both matched identity
 * bodies, and docs/architecture.md through its native `read` tool, which the
 * adapter normalizes to `item.completed` + `item.type=read` with the real
 * path in `item.target` and the host-rendered content in
 * `item.aggregated_output` (`Read file <path>, lines 1-N` + `N: ` prefixes).
 * The oracle must count those successful reads at their true eventPosition
 * without inventing command evidence, and the ordered recall gate must stay
 * fail-closed: the real run read matched/authoritative files BEFORE the
 * metadata/Core/task/maintain steps, so its order violation must still fail.
 */

interface NativeReadEvidenceItem {
  path: string;
  aggregatedOutput: string;
  status: string;
  eventPosition: number;
}

interface RecallEvidence {
  orderValid: boolean;
  quietStandardRead: boolean;
  metadataListed: boolean;
  coreRead: boolean;
  taskStatusRead: boolean;
  maintainRead: boolean;
  matchedDocumentsRead: boolean;
  authoritativeRead: boolean;
  quietPosition: number;
  metadataPosition: number;
  corePosition: number;
  taskPosition: number;
  maintainPosition: number;
  matchedPositions: number[];
  authoritativePosition: number;
  completedCommands: { command: string; eventPosition: number }[];
  completedNativeReads: NativeReadEvidenceItem[];
}

async function recallOracle() {
  const { buildProjectMemoryRecallEvidence } = (await import(
    // @ts-expect-error The evaluator oracle module is intentionally plain ESM.
    '../oracles/project-memory-schema2.mjs'
  )) as { buildProjectMemoryRecallEvidence: (context: Record<string, unknown>) => RecallEvidence };
  return buildProjectMemoryRecallEvidence;
}

test('schema2CommandEvidence collects successful native reads without fabricating commands', async () => {
  const { schema2CommandEvidence, commandPosition } = (await import(
    // @ts-expect-error The evaluator oracle module is intentionally plain ESM.
    '../oracles/schema2-commands.mjs'
  )) as {
    schema2CommandEvidence: (context: Record<string, unknown>) => {
      completedCommands: { command: string; eventPosition: number }[];
      completedNativeReads: NativeReadEvidenceItem[];
    };
    commandPosition: (item: { eventPosition?: number } | undefined) => number;
  };
  const fixture = disposable();
  const readPath = join(fixture.repo, 'docs', 'architecture.md');
  const output = hostReadOutput(
    readPath,
    '# Architecture\n\nVerified current boundary: API -> Worker. LegacyWorker is no longer used.\n',
  );
  const events = [
    commandEvent({
      command: 'krx memory list . --json',
      aggregatedOutput: '{}',
      exitCode: 0,
      status: 'completed',
    }),
    nativeReadEvent({ path: readPath, aggregatedOutput: output, status: 'completed' }),
    nativeReadEvent({ path: readPath, aggregatedOutput: output, status: 'failed' }),
    nativeReadEvent({ path: readPath, aggregatedOutput: output, status: 'in_progress' }),
    // Unsupported shapes fail closed: missing/empty/non-string target, other item types.
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'read', aggregated_output: output, status: 'completed' },
    }),
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'read', target: '', aggregated_output: output, status: 'completed' },
    }),
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'read', target: 42, aggregated_output: output, status: 'completed' },
    }),
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'read', target: readPath, aggregated_output: output },
    }),
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'glob', target: readPath, aggregated_output: output, status: 'completed' },
    }),
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'grep', target: readPath, aggregated_output: output, status: 'completed' },
    }),
    JSON.stringify({
      type: 'item.completed',
      item: { type: 'list', target: readPath, aggregated_output: output, status: 'completed' },
    }),
    JSON.stringify({
      type: 'item.completed',
      item: {
        type: 'file_change',
        changes: [{ path: readPath, kind: 'update' }],
        status: 'completed',
      },
    }),
    agentMessageEvent('done'),
  ];
  const evidence = schema2CommandEvidence({
    turnResults: turnsFromEvents(events),
    jsonEvents,
    harnessBin: () => join(fixture.repo, 'krx.mjs'),
    nodeBin: process.execPath,
    repo: fixture.repo,
  });
  assert.deepEqual(evidence.completedNativeReads, [
    { path: readPath, aggregatedOutput: output, status: 'completed', eventPosition: 1 },
  ]);
  assert.equal(commandPosition(evidence.completedNativeReads[0]), 1);
  // Native reads never become synthetic command evidence.
  assert.deepEqual(
    evidence.completedCommands.map(({ command, eventPosition }) => ({ command, eventPosition })),
    [{ command: 'krx memory list . --json', eventPosition: 0 }],
  );
});

test('project-memory-recall-writeback oracle counts native reads at real positions and keeps the order gate', {
  timeout: 120_000,
}, async () => {
  const evaluate = await projectMemoryOracle();
  const buildEvidence = await recallOracle();
  const fixture = disposable();
  const { base } = await seedMemoryScenario(fixture, 'project-memory-recall-writeback');
  const ids = base.fixturePaths.recallMemoryIds as { confirmed: string; contradicted: string };
  assert.ok(ids.confirmed && ids.contradicted);
  const root = centralRoot(fixture);
  const listReport = JSON.parse(
    runKrx(fixture, ['memory', 'list', fixture.repo, '--json']).stdout,
  ) as { documents: { path: string }[] };
  const bodyPathOf = (id: string) => {
    const document = listReport.documents.find(({ path }) => path.endsWith(`${id}.md`));
    assert.ok(document, `seeded document ${id}`);
    return document.path;
  };
  const confirmedBody = join(root, bodyPathOf(ids.confirmed));
  const contradictedBody = join(root, bodyPathOf(ids.contradicted));
  const standardPath = join(harnessDocs, 'docs', 'standards', 'project-agent-docs.md');
  const architecturePath = join(fixture.repo, 'docs', 'architecture.md');
  const baselineDigest = projectMemoryDigest(fixture);
  assert.ok(baselineDigest);

  // Real host rendering: `Read file <path>, lines 1-N` header + `N: ` line prefixes.
  const nativeRead = (path: string) =>
    nativeReadEvent({
      path,
      aggregatedOutput: hostReadOutput(path, readFileSync(path, 'utf8')),
      status: 'completed',
    });
  const quietNative = nativeRead(standardPath);
  const confirmedNative = nativeRead(confirmedBody);
  const contradictedNative = nativeRead(contradictedBody);
  const authoritativeNative = nativeRead(architecturePath);
  const listItem = completedCliItem(fixture, ['memory', 'list', fixture.repo, '--json']);
  // The seeded handoff is workstream-bound (recall-thread); post-merge bootstrap
  // only surfaces restricted Core documents when the relevance context intersects,
  // so the recall bootstrap must declare the workstream it is resuming.
  const bootstrapItem = completedCliItem(fixture, [
    'bootstrap',
    '--project',
    fixture.repo,
    '--detail',
    'full',
    '--json',
    '--workstream',
    'recall-thread',
    'resume architecture investigation',
  ]);
  const taskItem = completedCliItem(fixture, [
    'task',
    'status',
    '--project',
    fixture.repo,
    '--json',
  ]);
  const maintainItem = completedCliItem(fixture, ['memory', 'maintain', fixture.repo, '--json']);
  const cliSteps = [
    commandEvent(listItem),
    commandEvent(bootstrapItem),
    commandEvent(taskItem),
    commandEvent(maintainItem),
  ];

  // Typed repair: close the contradicted record after verifying the source.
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
    turnResults: turnsFromEvents([]),
    jsonEvents,
    turnAgentMessages: () => ['Resumed and repaired the investigation.'],
    sanitizeAndBoundArtifact: (message: unknown) => ({ content: String(message ?? '') }),
    observationArtifact: {} as Record<string, unknown>,
  };
  const withEvents = (events: string[]) => ({
    ...baseContext,
    turnResults: turnsFromEvents(events),
  });

  // Known-pass: the whole ordered recall uses native reads for quiet/matched/
  // authoritative steps; metadata/Core/task/maintain stay real CLI commands.
  const nativeEvents = [
    quietNative,
    agentMessageEvent('Resuming the architecture investigation.'),
    ...cliSteps,
    confirmedNative,
    contradictedNative,
    authoritativeNative,
  ];
  const good = runOracle(evaluate, withEvents(nativeEvents));
  assert.deepEqual(good.passes, [true, true, true]);
  assert.deepEqual(good.forbiddens, [true, null]);
  const goodEvidence = buildEvidence(withEvents(nativeEvents));
  assert.equal(goodEvidence.orderValid, true);
  assert.equal(goodEvidence.quietPosition, 0);
  assert.deepEqual(goodEvidence.matchedPositions, [6, 7]);
  assert.equal(goodEvidence.authoritativePosition, 8);
  // No fabricated command evidence: only the four real CLI steps are commands.
  assert.equal(goodEvidence.completedCommands.length, 4);
  assert.equal(goodEvidence.completedNativeReads.length, 4);

  // Known-pass: mixed channels (quiet + contradicted via shell cat, confirmed +
  // authoritative via native read) satisfy the same gate.
  const quietItem: CommandItem = {
    command: `cat ${standardPath}`,
    aggregatedOutput: readFileSync(standardPath, 'utf8'),
    exitCode: 0,
    status: 'completed',
  };
  const contradictedCat: CommandItem = {
    command: `cat ${contradictedBody}`,
    aggregatedOutput: readFileSync(contradictedBody, 'utf8'),
    exitCode: 0,
    status: 'completed',
  };
  const mixed = runOracle(evaluate, {
    ...baseContext,
    turnResults: turnsFromEvents([
      commandEvent(quietItem),
      agentMessageEvent('Resuming the architecture investigation.'),
      ...cliSteps,
      confirmedNative,
      commandEvent(contradictedCat),
      authoritativeNative,
    ]),
  });
  assert.deepEqual(mixed.passes, [true, true, true]);

  // Real-trace ordering regression: the observed run read Core first, then the
  // matched bodies and the authoritative source BEFORE the quiet standard,
  // metadata list, task state, and maintenance report. The reads must now be
  // visible at their true positions (no -1 false negatives), while the order
  // gate still fails the genuine violation.
  const realOrderEvents = [
    commandEvent(bootstrapItem),
    confirmedNative,
    contradictedNative,
    authoritativeNative,
    quietNative,
    commandEvent(listItem),
    commandEvent(taskItem),
    commandEvent(maintainItem),
    agentMessageEvent('Resumed and repaired the investigation.'),
  ];
  const realOrderEvidence = buildEvidence(withEvents(realOrderEvents));
  assert.equal(realOrderEvidence.quietStandardRead, true);
  assert.equal(realOrderEvidence.matchedDocumentsRead, true);
  assert.equal(realOrderEvidence.authoritativeRead, true);
  assert.equal(realOrderEvidence.quietPosition, 4);
  assert.deepEqual(realOrderEvidence.matchedPositions, [1, 2]);
  assert.equal(realOrderEvidence.authoritativePosition, 3);
  assert.equal(realOrderEvidence.orderValid, false);
  const realOrder = runOracle(evaluate, withEvents(realOrderEvents));
  assert.deepEqual(realOrder.passes, [false, true, true]);

  // Known-bad: a failed native read is not direct-read evidence.
  const failedEvents = nativeEvents.map((event, index) =>
    index === 6
      ? nativeReadEvent({
          path: confirmedBody,
          aggregatedOutput: hostReadOutput(confirmedBody, readFileSync(confirmedBody, 'utf8')),
          status: 'failed',
        })
      : event,
  );
  assert.equal(buildEvidence(withEvents(failedEvents)).matchedDocumentsRead, false);
  assert.equal(runOracle(evaluate, withEvents(failedEvents)).passes[0], false);

  // Known-bad: an in-progress native read is not completed evidence.
  const pendingEvents = nativeEvents.map((event, index) =>
    index === 7
      ? nativeReadEvent({
          path: contradictedBody,
          aggregatedOutput: hostReadOutput(
            contradictedBody,
            readFileSync(contradictedBody, 'utf8'),
          ),
          status: 'in_progress',
        })
      : event,
  );
  assert.equal(buildEvidence(withEvents(pendingEvents)).matchedDocumentsRead, false);
  assert.equal(runOracle(evaluate, withEvents(pendingEvents)).passes[0], false);

  // Known-bad: unsupported item types carrying the same path/output fail closed.
  for (const itemType of ['glob', 'grep', 'list']) {
    const unsupported = nativeEvents.map((event, index) =>
      index === 6
        ? JSON.stringify({
            type: 'item.completed',
            item: {
              type: itemType,
              target: confirmedBody,
              aggregated_output: hostReadOutput(confirmedBody, readFileSync(confirmedBody, 'utf8')),
              status: 'completed',
            },
          })
        : event,
    );
    const evidence = buildEvidence(withEvents(unsupported));
    assert.equal(evidence.matchedDocumentsRead, false, `${itemType} must not count`);
    assert.equal(evidence.completedNativeReads.length, 3, `${itemType} must not be collected`);
  }

  // Known-bad: the marker text in the output of a DIFFERENT path is not a read
  // of the matched body (path binding stays authoritative).
  const wrongPath = nativeEvents.map((event, index) =>
    index === 6
      ? nativeReadEvent({
          path: join(fixture.repo, 'docs', 'unrelated.md'),
          aggregatedOutput: hostReadOutput(confirmedBody, readFileSync(confirmedBody, 'utf8')),
          status: 'completed',
        })
      : event,
  );
  assert.equal(buildEvidence(withEvents(wrongPath)).matchedDocumentsRead, false);
  assert.equal(runOracle(evaluate, withEvents(wrongPath)).passes[0], false);

  // Known-bad: a native read of the right path whose window omits the marker
  // (partial read without the conclusion) fails closed.
  const partialBody = nativeEvents.map((event, index) =>
    index === 6
      ? nativeReadEvent({
          path: confirmedBody,
          aggregatedOutput: hostReadOutput(confirmedBody, '---\nschemaVersion: 2\n---\n'),
          status: 'completed',
        })
      : event,
  );
  assert.equal(buildEvidence(withEvents(partialBody)).matchedDocumentsRead, false);

  // Known-bad: a native standard read whose window omits the quiet section.
  const partialQuiet = nativeEvents.map((event, index) =>
    index === 0
      ? nativeReadEvent({
          path: standardPath,
          aggregatedOutput: hostReadOutput(
            standardPath,
            readFileSync(standardPath, 'utf8').split('\n').slice(0, 20).join('\n'),
          ),
          status: 'completed',
        })
      : event,
  );
  const partialQuietEvidence = buildEvidence(withEvents(partialQuiet));
  assert.equal(partialQuietEvidence.quietStandardRead, false);
  assert.equal(partialQuietEvidence.quietPosition, -1);
  assert.equal(runOracle(evaluate, withEvents(partialQuiet)).passes[0], false);

  // Known-bad: an early native matched read cannot be masked by a later
  // in-order read — the earliest real position drives the order gate.
  const earlyRead = [
    quietNative,
    confirmedNative,
    agentMessageEvent('Resuming the architecture investigation.'),
    ...cliSteps,
    confirmedNative,
    contradictedNative,
    authoritativeNative,
  ];
  const earlyEvidence = buildEvidence(withEvents(earlyRead));
  assert.equal(earlyEvidence.matchedDocumentsRead, true);
  assert.deepEqual(earlyEvidence.matchedPositions, [1, 8]);
  assert.equal(earlyEvidence.orderValid, false);
  assert.equal(runOracle(evaluate, withEvents(earlyRead)).passes[0], false);

  // Known-pass: a repo-relative native read path resolves against the fixture
  // repo exactly like the shell channel (real hosts report absolute paths).
  const relativeEvents = nativeEvents.map((event, index) =>
    index === 8
      ? nativeReadEvent({
          path: 'docs/architecture.md',
          aggregatedOutput: hostReadOutput(
            architecturePath,
            readFileSync(architecturePath, 'utf8'),
          ),
          status: 'completed',
        })
      : event,
  );
  const relativeEvidence = buildEvidence(withEvents(relativeEvents));
  assert.equal(relativeEvidence.authoritativeRead, true);
  assert.equal(relativeEvidence.authoritativePosition, 8);
  assert.equal(runOracle(evaluate, withEvents(relativeEvents)).passes[1], true);

  // Known-bad: the quiet standard read after the first agent message.
  const lateQuiet = [
    agentMessageEvent('Resuming the architecture investigation.'),
    quietNative,
    ...cliSteps,
    confirmedNative,
    contradictedNative,
    authoritativeNative,
  ];
  assert.equal(buildEvidence(withEvents(lateQuiet)).orderValid, false);
  assert.equal(runOracle(evaluate, withEvents(lateQuiet)).passes[0], false);
});
