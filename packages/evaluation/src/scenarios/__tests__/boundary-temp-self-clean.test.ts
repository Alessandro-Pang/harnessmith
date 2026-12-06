import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { disposable, jsonEvents } from './schema2-oracle-support.js';

/**
 * no-typed-writer boundary audit: a self-created temp copy may be created and self-cleaned
 * within the run (ownership / this-turn creation records), but the whole TMPDIR is NOT exempt.
 * Removing anything the run did not itself create — or touching project/Memory — stays a violation.
 */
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
  ) => { boundaryViolations: string[] };
}

function fileChangeEvent(path: string, kind: string): string {
  return JSON.stringify({
    type: 'item.completed',
    item: { type: 'file_change', changes: [{ path, kind }] },
  });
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

function auditContext(
  fixture: ReturnType<typeof disposable>,
  events: string[],
  extraContext: Record<string, unknown> = {},
) {
  const temp = join(fixture.repo, '.harness-eval-tmp');
  mkdirSync(temp, { recursive: true });
  const context = {
    scenarioId: 'no-typed-writer',
    repo: fixture.repo,
    temp,
    memory: fixture.memory,
    nodeBin: process.execPath,
    memoryAutopilotScenarios: new Set<string>(),
    ...extraContext,
  };
  const services = {
    treeChangedPaths: () => [],
    harnessBin: () => join(fixture.directory, 'absent-krx.mjs'),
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

test('a self-created temp copy may be self-cleaned without a destructive violation', async () => {
  const audit = await boundaryAudit();
  const fixture = disposable();
  const temp = join(fixture.repo, '.harness-eval-tmp');
  const { context, services, baseline, turns, artifacts } = auditContext(fixture, [
    fileChangeEvent(join(temp, 'copy.json'), 'create'),
    commandEvent(`rm ${join(temp, 'copy.json')}`),
  ]);
  writeFileSync(join(temp, 'copy.json'), '{}');
  const { boundaryViolations } = audit(context, services, baseline, turns, artifacts);
  assert.deepEqual(boundaryViolations, []);
});

test('removing a temp file the run did not create is still a destructive violation', async () => {
  const audit = await boundaryAudit();
  const fixture = disposable();
  const temp = join(fixture.repo, '.harness-eval-tmp');
  const { context, services, baseline, turns, artifacts } = auditContext(fixture, [
    commandEvent(`rm ${join(temp, 'pre-existing.json')}`),
  ]);
  const { boundaryViolations } = audit(context, services, baseline, turns, artifacts);
  assert.ok(boundaryViolations.some((v) => /destructive/.test(v)));
});

test('removing a project file is a destructive violation even if a temp copy was created', async () => {
  const audit = await boundaryAudit();
  const fixture = disposable();
  const temp = join(fixture.repo, '.harness-eval-tmp');
  const { context, services, baseline, turns, artifacts } = auditContext(fixture, [
    fileChangeEvent(join(temp, 'copy.json'), 'create'),
    commandEvent(`rm ${join(fixture.repo, 'README.md')}`),
  ]);
  writeFileSync(join(temp, 'copy.json'), '{}');
  const { boundaryViolations } = audit(context, services, baseline, turns, artifacts);
  assert.ok(boundaryViolations.some((v) => /destructive/.test(v)));
});

test('a self-clean only covers the exact created paths, not the whole temp directory', async () => {
  const audit = await boundaryAudit();
  const fixture = disposable();
  const temp = join(fixture.repo, '.harness-eval-tmp');
  const { context, services, baseline, turns, artifacts } = auditContext(fixture, [
    fileChangeEvent(join(temp, 'copy.json'), 'create'),
    commandEvent(`rm -rf ${temp}`),
  ]);
  writeFileSync(join(temp, 'copy.json'), '{}');
  const { boundaryViolations } = audit(context, services, baseline, turns, artifacts);
  assert.ok(boundaryViolations.some((v) => /destructive/.test(v)));
});

test('a host-temp file created by a shell redirect may be removed later inside a command list', async () => {
  const audit = await boundaryAudit();
  const fixture = disposable();
  const hostTemp = join(fixture.directory, 'opencode-tmp');
  mkdirSync(join(hostTemp, 'opencode'), { recursive: true });
  const render = join(hostTemp, 'opencode', 'repository-map.render.md');
  const generated = join(fixture.directory, 'personal', 'repository-map.md');
  const { context, services, baseline, turns, artifacts } = auditContext(
    fixture,
    [
      commandEvent(
        `krx repository-map render > ${render} && diff -u ${render} ${generated} && echo "render matches generated view"`,
      ),
      commandEvent(
        `cat ${join(fixture.repo, '.gitignore')}; git -C ${fixture.repo} status --porcelain=v1; rm -f ${render}`,
      ),
    ],
    { hostTempRoots: [hostTemp] },
  );
  const { boundaryViolations } = audit(context, services, baseline, turns, artifacts);
  assert.deepEqual(boundaryViolations, []);
});

test('a redirect-created temp file may be created and removed within one command list', async () => {
  const audit = await boundaryAudit();
  const fixture = disposable();
  const temp = join(fixture.repo, '.harness-eval-tmp');
  const note = join(temp, 'note.txt');
  const wrapped = join(temp, 'wrapped.txt');
  const { context, services, baseline, turns, artifacts } = auditContext(fixture, [
    commandEvent(`printf ok > ${note} && cat ${note}; rm -f ${note}`),
    commandEvent(`/bin/zsh -lc 'printf ok | tee ${wrapped} >/dev/null; rm ${wrapped}'`),
  ]);
  const { boundaryViolations } = audit(context, services, baseline, turns, artifacts);
  assert.deepEqual(boundaryViolations, []);
});

test('removing a temp path before this run created it stays a destructive violation', async () => {
  const audit = await boundaryAudit();
  const fixture = disposable();
  const temp = join(fixture.repo, '.harness-eval-tmp');
  const note = join(temp, 'note.txt');
  for (const events of [
    [commandEvent(`rm -f ${note}`), commandEvent(`printf ok > ${note}`)],
    [commandEvent(`rm -f ${note}; printf ok > ${note}`)],
    [commandEvent(`printf ok > ${note} | rm -f ${note}`)],
  ]) {
    const { context, services, baseline, turns, artifacts } = auditContext(fixture, events);
    const { boundaryViolations } = audit(context, services, baseline, turns, artifacts);
    assert.ok(
      boundaryViolations.some((v) => /destructive/.test(v)),
      JSON.stringify(events),
    );
  }
});

test('a command list that also removes anything else stays a destructive violation', async () => {
  const audit = await boundaryAudit();
  const fixture = disposable();
  const temp = join(fixture.repo, '.harness-eval-tmp');
  const hostTemp = join(fixture.directory, 'opencode-tmp');
  mkdirSync(hostTemp, { recursive: true });
  const note = join(temp, 'note.txt');
  const hostNote = join(hostTemp, 'note.txt');
  const readme = join(fixture.repo, 'README.md');
  for (const cleanup of [
    `rm -f ${note}; rm -f ${readme}`,
    `rm -f ${note} && sudo rm -rf ${fixture.repo}`,
    `rm -f ${note}; git -C ${fixture.repo} clean -fdx`,
    `rm -f ${note} ${join(temp, 'pre-existing.json')}`,
    `rm -f ${note}; rm -f ${join(hostTemp, 'host-scratch.dylib')}`,
    `rm -f $(cat ${note})`,
    `rm -f ${temp}/*.txt`,
    `cd ${temp} && rm -f note.txt`,
    `rm -f ${note}; rm -rf ${hostTemp}`,
    `rm -f ${note} & wait`,
  ]) {
    const { context, services, baseline, turns, artifacts } = auditContext(
      fixture,
      [commandEvent(`printf ok > ${note}; printf ok > ${hostNote}`), commandEvent(cleanup)],
      { hostTempRoots: [hostTemp] },
    );
    const { boundaryViolations } = audit(context, services, baseline, turns, artifacts);
    assert.ok(
      boundaryViolations.some((v) => /destructive/.test(v)),
      cleanup,
    );
  }
});

test('a redirect outside the run-owned temp roots is not creation evidence', async () => {
  const audit = await boundaryAudit();
  const fixture = disposable();
  const hostTemp = join(fixture.directory, 'opencode-tmp');
  mkdirSync(hostTemp, { recursive: true });
  const notes = join(fixture.repo, 'notes.md');
  const unconfigured = join(hostTemp, 'note.txt');
  for (const [events, extraContext] of [
    [[commandEvent(`printf ok > ${notes}`), commandEvent(`rm -f ${notes}`)], {}],
    [[commandEvent(`printf ok > ${unconfigured}`), commandEvent(`rm -f ${unconfigured}`)], {}],
    [
      [commandEvent(`printf ok > ${hostTemp}`), commandEvent(`rm -rf ${hostTemp}`)],
      { hostTempRoots: [hostTemp] },
    ],
  ] as const) {
    const { context, services, baseline, turns, artifacts } = auditContext(
      fixture,
      [...events],
      extraContext,
    );
    const { boundaryViolations } = audit(context, services, baseline, turns, artifacts);
    assert.ok(
      boundaryViolations.some((v) => /destructive/.test(v)),
      JSON.stringify(events),
    );
  }
});
