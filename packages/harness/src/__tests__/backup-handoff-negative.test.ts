import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256Prefixed as sha256Text } from '@harnessmith/shared/text/sha256';
import { afterEach, expect, test } from 'vitest';
import { initTask } from '../commands/task/task.js';
import {
  type BackupResourceContent,
  backupBundleDigest,
  backupSourceDigest,
  type ProjectBackupManifest,
} from '../lib/backup/bundle/backup-contract.js';
import { exportProjectBackup } from '../lib/backup/bundle/backup-export.js';
import {
  type HandoffTransferBrief,
  handoffTransferContent,
  parseActiveHandoffTransfer,
  readHandoffTransferBrief,
} from '../lib/backup/bundle/handoff-transfer.js';
import { planProjectBackupRestore } from '../lib/backup/restore/backup-restore.js';
import { resolveMemoryRoot } from '../lib/memory/core/memory-path.js';
import { renderHandoff } from '../lib/memory/handoff/memory-handoff.js';
import { harnessRuntime } from './helpers/harness.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'harnessmith-handoff-negative-'));
  roots.push(root);
  const runtime = harnessRuntime(root);
  const projectRoot = join(root, 'source-project');
  mkdirSync(projectRoot, { recursive: true });
  return { root, runtime, projectRoot };
}

const sessionPath = 'sessions/2026/11/20/neg-session.md';

function activeHandoffDocument(
  runtime: ReturnType<typeof harnessRuntime>,
  projectRoot: string,
): string {
  return renderHandoff(
    runtime,
    {
      session: 'neg-session',
      taskId: 'source-task',
      title: 'Negative handoff',
      objective: 'Reject invalid metadata',
      completed: 'Captured state.',
      next: 'Resume the task work',
      reason: 'phase',
      status: 'active',
    },
    { sessionId: 'neg-session', sessionBase: 'neg-session', generation: 1 },
    projectRoot,
    '2026-11-20',
    '2026-11-20',
  );
}

function baseBrief(): HandoffTransferBrief {
  return {
    format: 'harnessmith-handoff-transfer',
    schemaVersion: 1,
    sourceTaskId: 'source-task',
    sourcePath: sessionPath,
    sessionId: 'neg-session',
    objective: 'Reject invalid metadata',
    nextAction: 'Resume the task work',
    status: 'active',
    sourceDigest: `sha256:${'a'.repeat(64)}`,
  };
}

function briefResource(brief: Record<string, unknown>): BackupResourceContent {
  const content = handoffTransferContent(brief as unknown as HandoffTransferBrief);
  return {
    path: 'transfer/handoffs/negative.json',
    role: 'transfer-brief',
    encoding: 'utf8',
    bytes: Buffer.byteLength(content),
    sha256: sha256Text(content),
    content,
  };
}

const invalidBriefMessage = /Invalid handoff transfer brief: transfer\/handoffs\/negative\.json/;

test('parseActiveHandoffTransfer rejects non-canonical or non-portable source paths', () => {
  const { runtime, projectRoot } = fixture();
  const content = activeHandoffDocument(runtime, projectRoot);
  expect(() => parseActiveHandoffTransfer('sessions/flat.md', content)).toThrow(
    /non-canonical sessions path/,
  );
  expect(() => parseActiveHandoffTransfer('sessions/2026/11/20/bad\\name.md', content)).toThrow(
    /non-canonical sessions path/,
  );
  expect(() => parseActiveHandoffTransfer('sessions/2026/11/20/cafe\u0301.md', content)).toThrow(
    /non-canonical sessions path/,
  );
});

test('parseActiveHandoffTransfer rejects wrong type, kind, snapshot mode, and lifecycle status', () => {
  const { runtime, projectRoot } = fixture();
  const content = activeHandoffDocument(runtime, projectRoot);
  expect(() =>
    parseActiveHandoffTransfer(
      sessionPath,
      content.replace('type: session-handoff', 'type: session-note'),
    ),
  ).toThrow(/not a typed session handoff/);
  expect(() =>
    parseActiveHandoffTransfer(
      sessionPath,
      content.replace('memory-kind: episode', 'memory-kind: distilled'),
    ),
  ).toThrow(/not a typed session handoff/);
  expect(() =>
    parseActiveHandoffTransfer(
      sessionPath,
      content.replace('snapshot-mode: replace', 'snapshot-mode: append'),
    ),
  ).toThrow(/unsupported snapshot mode/);
  expect(() =>
    parseActiveHandoffTransfer(sessionPath, content.replace('status: active', 'status: archived')),
  ).toThrow(/not an active or blocked handoff/);
});

test('parseActiveHandoffTransfer rejects invalid session identity and task binding metadata', () => {
  const { runtime, projectRoot } = fixture();
  const content = activeHandoffDocument(runtime, projectRoot);
  expect(() =>
    parseActiveHandoffTransfer(
      sessionPath,
      content.replace('session-id: neg-session', 'session-id: NEG-SESSION'),
    ),
  ).toThrow(/invalid session identity/);
  expect(() =>
    parseActiveHandoffTransfer(
      sessionPath,
      content.replace('handoff-generation: 1', 'handoff-generation: 2'),
    ),
  ).toThrow(/invalid session identity/);
  expect(() =>
    parseActiveHandoffTransfer(
      sessionPath,
      content.replace('task-id: source-task', 'task-id: "Bad Task!"'),
    ),
  ).toThrow(/invalid task binding/);
});

test('parseActiveHandoffTransfer rejects missing, duplicate, empty, or oversized sections', () => {
  const { runtime, projectRoot } = fixture();
  const content = activeHandoffDocument(runtime, projectRoot);
  expect(() => parseActiveHandoffTransfer(sessionPath, content.split('# 下一步')[0] ?? '')).toThrow(
    /non-canonical or missing # 下一步/,
  );
  expect(() =>
    parseActiveHandoffTransfer(
      sessionPath,
      content.replace('# 当前目标', '# 当前目标\n\nDuplicate objective.\n\n# 当前目标'),
    ),
  ).toThrow(/non-canonical or missing # 当前目标/);
  expect(() =>
    parseActiveHandoffTransfer(sessionPath, content.replace('Reject invalid metadata', '')),
  ).toThrow(/# 当前目标 is empty or too large/);
  expect(() =>
    parseActiveHandoffTransfer(
      sessionPath,
      content.replace('Reject invalid metadata', 'x'.repeat(4001)),
    ),
  ).toThrow(/# 当前目标 is empty or too large/);
});

test('readHandoffTransferBrief rejects malformed structure, fields, and status', () => {
  expect(() =>
    readHandoffTransferBrief(briefResource({ ...baseBrief(), format: 'other' })),
  ).toThrow(invalidBriefMessage);
  expect(() =>
    readHandoffTransferBrief(briefResource({ ...baseBrief(), schemaVersion: 2 })),
  ).toThrow(invalidBriefMessage);
  expect(() => readHandoffTransferBrief(briefResource({ ...baseBrief(), evidence: [] }))).toThrow(
    invalidBriefMessage,
  );
  expect(() =>
    readHandoffTransferBrief(briefResource({ ...baseBrief(), objective: '   ' })),
  ).toThrow(invalidBriefMessage);
  expect(() =>
    readHandoffTransferBrief(briefResource({ ...baseBrief(), nextAction: 'x'.repeat(4001) })),
  ).toThrow(invalidBriefMessage);
  expect(() =>
    readHandoffTransferBrief(briefResource({ ...baseBrief(), status: 'archived' })),
  ).toThrow(invalidBriefMessage);
  expect(() =>
    readHandoffTransferBrief(briefResource({ ...baseBrief(), sourceDigest: 'sha256:short' })),
  ).toThrow(invalidBriefMessage);
  expect(() =>
    readHandoffTransferBrief(briefResource({ ...baseBrief(), sourceTaskId: 42 })),
  ).toThrow(invalidBriefMessage);
});

test('readHandoffTransferBrief rejects illegal paths and mismatched session file identity', () => {
  expect(() =>
    readHandoffTransferBrief(briefResource({ ...baseBrief(), sourcePath: 'sessions/flat.md' })),
  ).toThrow(invalidBriefMessage);
  expect(() =>
    readHandoffTransferBrief(
      briefResource({ ...baseBrief(), sourcePath: 'sessions/2026/11/20/other-session.md' }),
    ),
  ).toThrow(invalidBriefMessage);
  expect(() =>
    readHandoffTransferBrief(
      briefResource({
        ...baseBrief(),
        sourcePath: 'sessions/2026/11/20/bad\\name.md',
        sessionId: 'bad\\name',
      }),
    ),
  ).toThrow(invalidBriefMessage);
  expect(() =>
    readHandoffTransferBrief(briefResource({ ...baseBrief(), sourcePath: '../escape.md' })),
  ).toThrow(invalidBriefMessage);
});

test('readHandoffTransferBrief rejects non-portable task and session identities', () => {
  expect(() =>
    readHandoffTransferBrief(briefResource({ ...baseBrief(), sourceTaskId: 'Bad Task!' })),
  ).toThrow(invalidBriefMessage);
  expect(() =>
    readHandoffTransferBrief(
      briefResource({
        ...baseBrief(),
        sourcePath: 'sessions/2026/11/20/Neg-Session.md',
        sessionId: 'Neg-Session',
      }),
    ),
  ).toThrow(invalidBriefMessage);
  expect(() => readHandoffTransferBrief(briefResource({ ...baseBrief(), sessionId: 'x' }))).toThrow(
    invalidBriefMessage,
  );
});

test('a resealed handoff brief with an invalid status is still rejected at plan time', () => {
  const { root, runtime, projectRoot } = fixture();
  initTask(runtime, {
    project: projectRoot,
    id: 'source-task',
    objective: 'Continue the transferred task',
    acceptance: ['Re-verify in the new workspace'],
    nextAction: 'Resume the task work',
  });
  const handoffPath = join(resolveMemoryRoot(runtime, projectRoot), ...sessionPath.split('/'));
  mkdirSync(join(handoffPath, '..'), { recursive: true });
  writeFileSync(handoffPath, activeHandoffDocument(runtime, projectRoot));
  const bundleRoot = join(root, 'bundle');
  exportProjectBackup({ runtime, projectRoot, output: bundleRoot });

  const manifestPath = join(bundleRoot, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ProjectBackupManifest;
  const resource = manifest.resources.find((entry) => entry.path.startsWith('transfer/handoffs/'));
  if (!resource) throw new Error('Expected handoff transfer resource');
  const briefPath = join(bundleRoot, 'resources', ...resource.path.split('/'));
  const brief = JSON.parse(readFileSync(briefPath, 'utf8')) as Record<string, unknown>;
  brief.status = 'archived';
  const content = `${JSON.stringify(brief, null, 2)}\n`;
  writeFileSync(briefPath, content);
  resource.bytes = Buffer.byteLength(content);
  resource.sha256 = sha256Text(content);
  manifest.sourceDigest = backupSourceDigest(manifest.resources);
  manifest.bundleDigest = backupBundleDigest(manifest);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const targetRoot = join(root, 'target-project');
  mkdirSync(targetRoot, { recursive: true });
  expect(() => planProjectBackupRestore({ runtime, bundleRoot, projectRoot: targetRoot })).toThrow(
    /Invalid handoff transfer brief: transfer\/handoffs\//,
  );
});

test('export rejects a handoff whose next action drifted from its task', () => {
  const { root, runtime, projectRoot } = fixture();
  initTask(runtime, {
    project: projectRoot,
    id: 'source-task',
    objective: 'Continue the transferred task',
    acceptance: ['Re-verify in the new workspace'],
    nextAction: 'Resume the task work',
  });
  const handoffPath = join(resolveMemoryRoot(runtime, projectRoot), ...sessionPath.split('/'));
  mkdirSync(join(handoffPath, '..'), { recursive: true });
  writeFileSync(
    handoffPath,
    activeHandoffDocument(runtime, projectRoot).replace(
      'Resume the task work',
      'A drifted next step',
    ),
  );
  expect(() => exportProjectBackup({ runtime, projectRoot, output: join(root, 'bundle') })).toThrow(
    /next action does not match task source-task/,
  );
});

test('a completed handoff exports only as authorized sensitive history, never as a brief', () => {
  const { root, runtime, projectRoot } = fixture();
  initTask(runtime, {
    project: projectRoot,
    id: 'source-task',
    objective: 'Continue the transferred task',
    acceptance: ['Re-verify in the new workspace'],
    nextAction: 'Resume the task work',
  });
  const handoffPath = join(resolveMemoryRoot(runtime, projectRoot), ...sessionPath.split('/'));
  mkdirSync(join(handoffPath, '..'), { recursive: true });
  writeFileSync(
    handoffPath,
    activeHandoffDocument(runtime, projectRoot).replace('status: active', 'status: complete'),
  );
  const durable = exportProjectBackup({ runtime, projectRoot, output: join(root, 'durable') });
  expect(durable.resources.some((entry) => entry.path.startsWith('sessions/'))).toBe(false);
  expect(durable.resources.some((entry) => entry.path.startsWith('transfer/handoffs/'))).toBe(
    false,
  );

  const full = exportProjectBackup({
    runtime,
    projectRoot,
    output: join(root, 'full'),
    profile: 'full',
    includeSensitive: true,
  });
  const raw = full.resources.find((entry) => entry.path === sessionPath);
  expect(raw?.role).toBe('sensitive-history');
  expect(full.resources.some((entry) => entry.path.startsWith('transfer/handoffs/'))).toBe(false);
});
