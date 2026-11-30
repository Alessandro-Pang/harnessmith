import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, elementAt, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { runCli } from '../../../cli.js';
import { initProject } from '../../../commands/init.js';
import { resolveMemoryRoot } from '../../memory/core/memory-path.js';

test('a duplicate host signal replay leaves the persisted Handoff unchanged', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-host-signal-replay-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });
  execFileSync('git', ['-C', project, 'init', '-q']);
  const runtime = harnessRuntime(root);
  initProject(runtime, project, capturedIo());
  const payload = join(root, 'checkpoint.json');
  writeFileSync(
    payload,
    JSON.stringify({
      session: 'host-thread-42',
      title: 'Host signal replay',
      objective: 'Preserve the verified task state.',
      completed: 'The requested edit was verified.',
      verification: 'node verify.mjs docs/status.txt; exit 0',
      next: 'Continue with docs/follow-up.txt.',
      reason: 'compaction',
    }),
  );

  const first = capturedIo();
  assert.equal(
    runCli(['memory', 'capture-handoff', project, '--payload-file', payload, '--json'], {
      runtime,
      io: first,
    }),
    0,
  );
  const created = JSON.parse(elementAt(first.logs, 0));
  assert.equal(created.version, 2);
  const path = join(resolveMemoryRoot(runtime, project), created.bodyPath);
  const persisted = readFileSync(path, 'utf8');

  const replay = capturedIo();
  assert.equal(
    runCli(['memory', 'capture-handoff', project, '--payload-file', payload, '--json'], {
      runtime,
      io: replay,
    }),
    0,
  );
  const repeated = JSON.parse(elementAt(replay.logs, 0));
  // The same workstream generation is updated in place: no second snapshot,
  // and the recovery body bytes stay identical.
  assert.equal(repeated.memoryId, created.memoryId);
  assert.equal(repeated.handoffGeneration, created.handoffGeneration);
  assert.equal(readFileSync(path, 'utf8'), persisted);
});
