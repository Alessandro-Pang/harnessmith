import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { parse } from 'yaml';
import { capturedIo, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { recordTool, refreshTools, selectTool } from '../tools.js';

function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'harness-tools-evidence-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  return { root, runtime, project };
}

function stored(root: string): Array<Record<string, unknown>> {
  return parse(readFileSync(join(root, 'host', 'state', 'tools', 'inventory.yaml'), 'utf8'))
    .records;
}

test('a requirements.txt declaration can independently detect a target package', () => {
  const { root, runtime, project } = workspace();
  writeFileSync(join(project, 'requirements.txt'), 'PyAutoGUI==0.9.54\n');

  refreshTools(
    runtime,
    { projectRoot: project, capability: 'desktop-automation', apply: true },
    capturedIo(),
    { resolveCommand: () => undefined },
  );

  const pyautogui = stored(root).find((entry) => entry.id === 'pyautogui');
  assert.equal(pyautogui?.status, 'detected');
  assert.equal(pyautogui?.source, 'project-manifest');
});

test('an advertised provider with an unauthorized runtime is blocked, not mistaken for another provider missing', () => {
  const { runtime, project } = workspace();
  const evidence = join(project, 'evidence.json');
  writeFileSync(
    evidence,
    JSON.stringify({
      providers: ['anthropic'],
      apiTools: ['computer_toolset_20260801'],
      authorizedRuntime: false,
    }),
  );
  const report = refreshTools(
    runtime,
    {
      projectRoot: project,
      capability: 'computer-use',
      host: 'test-host',
      evidenceFile: evidence,
    },
    capturedIo(),
  );

  const target = (report.observations as Array<{ id: string; status: string }>).find(
    ({ id }) => id === 'anthropic-computer-use',
  );
  assert.equal(target?.status, 'blocked');
});

test('provider and apiTools channels produce one host record for the same API candidate', () => {
  const { root, runtime, project } = workspace();
  const evidence = join(project, 'evidence.json');
  writeFileSync(
    evidence,
    JSON.stringify({
      providers: ['anthropic'],
      apiTools: ['computer_toolset_20260801'],
      authorizedRuntime: true,
    }),
  );
  refreshTools(
    runtime,
    {
      projectRoot: project,
      capability: 'computer-use',
      apply: true,
      host: 'test-host',
      evidenceFile: evidence,
    },
    capturedIo(),
  );
  const provider = stored(root).filter((entry) => entry.id === 'anthropic-computer-use');
  assert.equal(provider.length, 1);
  assert.equal(provider[0]?.status, 'detected');
});

test('an evidence file cannot be used without a host identity', () => {
  const { runtime, project } = workspace();
  const evidence = join(project, 'evidence.json');
  writeFileSync(evidence, JSON.stringify({ mcp: ['context7'] }));
  assert.throws(
    () =>
      refreshTools(
        runtime,
        { projectRoot: project, capability: 'library-docs', evidenceFile: evidence },
        capturedIo(),
      ),
    /Host evidence requires --host/,
  );
});

test('result limits reject zero instead of returning unrelated candidates', () => {
  const { runtime, project } = workspace();
  assert.throws(
    () =>
      selectTool(
        runtime,
        { projectRoot: project, capability: 'content-search', limit: 0 },
        capturedIo(),
      ),
    /Tool result limit must be an integer from 1 to 10/,
  );
});

test('a record from another execution is not selected as current', () => {
  const { root, runtime, project } = workspace();
  recordTool(
    runtime,
    { projectRoot: project, id: 'ugrep', capabilities: ['content-search'], status: 'verified' },
    capturedIo(),
  );
  const report = selectTool(
    runtime,
    { projectRoot: project, capability: 'content-search', executionId: 'another-runtime' },
    capturedIo(),
  );
  assert.equal(report.status, 'discovery-required');
  assert.equal(existsSync(join(root, 'host', 'state', 'tools', 'inventory.yaml')), true);
});

test('record rejects an unsupported scope before writing', () => {
  const { root, runtime, project } = workspace();
  assert.throws(
    () =>
      recordTool(
        runtime,
        {
          projectRoot: project,
          id: 'custom-linter',
          capabilities: ['security-scan'],
          scope: 'session' as 'host',
          status: 'verified',
        },
        capturedIo(),
      ),
    /Tool scope must be machine, project, or host/,
  );
  assert.equal(existsSync(join(root, 'host', 'state', 'tools', 'inventory.yaml')), false);
});

test('refresh requires mandatory commands in addition to command aliases', () => {
  const { root, runtime, project } = workspace();
  refreshTools(runtime, { projectRoot: project, capability: 'yaml', apply: true }, capturedIo(), {
    resolveCommand: (command) => (command === 'yq' ? '/opt/yq' : undefined),
  });
  const yq = stored(root).find((entry) => entry.id === 'yq-kislyuk' && entry.scope === 'machine');
  assert.equal(yq?.status, 'missing');
});
