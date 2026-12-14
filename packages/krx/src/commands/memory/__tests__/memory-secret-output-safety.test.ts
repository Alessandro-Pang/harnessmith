import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, elementAt, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { runCli } from '../../../cli.js';
import { resolveMemoryRoot } from '../../../lib/memory/core/memory-path.js';
import { checkpointTask, closeTask, initTask, taskStatus } from '../../task/task.js';
import { updateAcceptance } from '../../task/task-acceptance.js';
import { verifyAcceptance } from '../../task/task-verification.js';
import { memorySearch } from '../memory.js';
import { acceptHandoffCommand, captureHandoffStorageCommand } from '../memory-handoff-claims.js';
import { archiveMemory } from '../memory-lifecycle.js';
import { reconcileProfile, removeProfileEntry, setProfileAutopilot } from '../memory-profile.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harness-memory-secret-output-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  execFileSync('git', ['-C', project, 'init', '-q']);
  return { project, runtime: harnessRuntime(root) };
}

function _memoryDocument(title: string): string {
  return `---
title: ${title}
description: ${title} memory
type: session-handoff
memory-kind: episode
status: active
owners: [test-owner]
created: 2026-08-19
updated: 2026-08-19
project: test
tags: [test]
scope: []
source-refs: []
source-of-truth: false
schema-version: 1
---
`;
}

function _expectNoSecretDiagnostic(
  operation: (io: ReturnType<typeof capturedIo>) => unknown,
  secret: string,
): void {
  const io = capturedIo();
  let caught: unknown;
  try {
    operation(io);
  } catch (error) {
    caught = error;
  }
  assert.ok(caught instanceof Error);
  assert.match(caught.message, /memory (?:check|preflight) failed|secret material/i);
  const pattern = new RegExp(secret);
  assert.doesNotMatch(caught.message, pattern);
  assert.doesNotMatch([...io.logs, ...io.errors].join('\n'), pattern);
}

test('typed command request fields reject secrets without echoing their values', () => {
  const { project, runtime } = fixture();
  const secret = `ghp_${'L'.repeat(24)}`;
  const operations = [
    (io: ReturnType<typeof capturedIo>) =>
      captureHandoffStorageCommand(
        runtime,
        project,
        {
          session: 'safe-session',
          title: secret,
          objective: 'Keep fields private.',
          completed: 'Prepared the request.',
          next: 'Reject it.',
          reason: 'manual',
        },
        io,
      ),
    (io: ReturnType<typeof capturedIo>) =>
      captureHandoffStorageCommand(
        runtime,
        project,
        {
          session: 'safe-session',
          title: 'Safe handoff',
          objective: secret,
          completed: 'Prepared the request.',
          next: 'Reject it.',
          reason: 'manual',
        },
        io,
      ),
    (io: ReturnType<typeof capturedIo>) =>
      acceptHandoffCommand(
        runtime,
        project,
        { session: secret, generation: 1, owner: 'owner-a' },
        io,
      ),
    (io: ReturnType<typeof capturedIo>) =>
      reconcileProfile(
        runtime,
        {
          key: 'communication.secret',
          conclusion: 'Safe conclusion.',
          evidence: 'explicit',
          confidence: secret as 'high',
        },
        io,
      ),
    (io: ReturnType<typeof capturedIo>) => removeProfileEntry(runtime, { key: secret }, io),
    (io: ReturnType<typeof capturedIo>) =>
      setProfileAutopilot(runtime, { state: secret as 'enabled' }, io),
    (io: ReturnType<typeof capturedIo>) => archiveMemory(runtime, project, secret, {}, io),
    (io: ReturnType<typeof capturedIo>) =>
      memorySearch(runtime, project, secret, io, { json: true }),
  ];

  for (const operation of operations) {
    const io = capturedIo();
    let message = '';
    try {
      operation(io);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    assert.match(message, /secret material/i);
    assert.doesNotMatch(message, new RegExp(secret));
    assert.doesNotMatch([...io.logs, ...io.errors].join('\n'), new RegExp(secret));
  }
});

test('CLI output boundary redacts secret-bearing successful reports', () => {
  const { project, runtime } = fixture();
  const secret = `ghp_${'M'.repeat(24)}`;
  const io = capturedIo();
  const harnessRoot = join(project, 'secret-harness');
  mkdirSync(harnessRoot);
  writeFileSync(
    join(harnessRoot, 'manifest.json'),
    JSON.stringify({
      harnessVersion: secret,
      schemaVersion: 1,
      memorySchemaVersion: 1,
      node: '>=22',
    }),
  );
  const secretRuntime = { ...runtime, harnessRoot };

  // A withheld output is machine-readable in --json mode and never reports success.
  assert.equal(runCli(['version', '--json'], { runtime: secretRuntime, io }), 3);
  assert.deepEqual(io.errors, []);
  assert.equal(io.logs.length, 1);
  const report = JSON.parse(elementAt(io.logs, 0)) as {
    ok: boolean;
    error: { code: string; message: string };
  };
  assert.equal(report.ok, false);
  assert.equal(report.error.code, 'OUTPUT_REDACTED');
  assert.match(report.error.message, /output redacted.*secret material/i);
  assert.doesNotMatch(elementAt(io.logs, 0), new RegExp(secret));

  const humanIo = capturedIo();
  assert.equal(runCli(['version'], { runtime: secretRuntime, io: humanIo }), 3);
  assert.match(elementAt(humanIo.logs, 0), /output redacted.*secret material/i);
  assert.doesNotMatch(elementAt(humanIo.logs, 0), new RegExp(secret));
});

test('task request fields reject secrets before validation can echo them', () => {
  const { project, runtime } = fixture();
  const secret = `ghp_${'N'.repeat(24)}`;
  const operations = [
    (io: ReturnType<typeof capturedIo>) =>
      initTask(
        runtime,
        { project, id: secret, objective: 'Safe objective', acceptance: ['Safe'] },
        io,
      ),
    (io: ReturnType<typeof capturedIo>) => taskStatus({ project, id: secret }, io),
    (io: ReturnType<typeof capturedIo>) =>
      checkpointTask({ project, id: 'safe-id', summary: 'Safe', status: secret as 'pending' }, io),
    (io: ReturnType<typeof capturedIo>) =>
      updateAcceptance(
        {
          project,
          id: 'safe-id',
          criterion: secret,
          status: 'inconclusive',
        },
        io,
      ),
    (io: ReturnType<typeof capturedIo>) =>
      closeTask({ project, id: 'safe-id', summary: 'Safe', status: secret as 'complete' }, io),
    (io: ReturnType<typeof capturedIo>) =>
      verifyAcceptance(
        {
          project,
          id: 'safe-id',
          criterion: 'criterion-1',
          type: secret as 'test',
        },
        io,
      ),
  ];

  for (const operation of operations) {
    const io = capturedIo();
    let message = '';
    try {
      operation(io);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    assert.match(message, /secret material/i);
    assert.doesNotMatch(message, new RegExp(secret));
    assert.doesNotMatch([...io.logs, ...io.errors].join('\n'), new RegExp(secret));
  }
  assert.equal(existsSync(resolveMemoryRoot(runtime, project)), false);
});
