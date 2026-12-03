import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isUnsupportedSchemaError } from '@kyrbis/shared/errors/unsupported-schema';
import { onTestFinished, test } from 'vitest';
import { initTask } from '../../commands/task/task.js';
import { validateAuditEvent, validateStoredAuditEvent } from '../../lib/audit/audit-model.js';
import {
  initialGitBackupState,
  normalizeRemoteUrl,
  readGitBackupState,
  writeGitBackupState,
} from '../../lib/backup/git/git-backup-store.js';
import { backupRegistryRoot } from '../../lib/memory/project/project-registry-files.js';
import {
  emptySearchScanStats,
  resolveSearchScanLimits,
  type SearchDiscovery,
} from '../../lib/search/search-budget-contract.js';
import { scanSearchSources } from '../../lib/search/search-traversal.js';
import {
  readTask,
  readTaskRecordOnly,
  taskBelongsToCheckout,
  taskPath,
  writeTaskWithProgress,
} from '../../lib/task/task-store.js';
import {
  localWorkspaceDigest,
  workspaceDigest,
} from '../../lib/workspace/project-workspace-digest.js';
import { capturedIo, harnessRuntime } from '../helpers/harness.js';
import { taskProjectFixture } from '../helpers/task-project.js';
import { resolveTaskRoot } from '../helpers/task-store.js';

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'krx-lib-final-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function discovery(
  limits: Partial<ReturnType<typeof resolveSearchScanLimits>> = {},
): SearchDiscovery {
  return {
    candidates: [],
    limits: resolveSearchScanLimits(limits),
    stats: emptySearchScanStats(),
    skipped: [],
    deadline: Date.now() + 10_000,
  };
}

test.skipIf(process.platform === 'win32')(
  'search traversal records budget, symlink and read-error skips',
  () => {
    const root = tempRoot();
    writeFileSync(join(root, 'a.md'), 'a');
    writeFileSync(join(root, 'b.txt'), 'b');
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'sub', 'c.md'), 'c');
    symlinkSync(join(root, 'a.md'), join(root, 'link.md'));

    const normal = discovery();
    scanSearchSources([{ root, label: 'test' }], normal);
    assert.equal(normal.candidates.length, 2);
    assert.ok(normal.skipped.some((skip) => skip.reason === 'symlink'));

    const excluded = discovery();
    scanSearchSources([{ root, label: 'test', excludeDirectories: ['sub'] }], excluded);
    assert.equal(excluded.candidates.length, 1);

    const maxDirectories = discovery({ maxDirectories: 1 });
    scanSearchSources([{ root, label: 'test' }], maxDirectories);
    assert.ok(maxDirectories.skipped.some((skip) => skip.reason === 'max-directories'));

    const maxDepth = discovery({ maxDepth: 0 });
    scanSearchSources([{ root, label: 'test' }], maxDepth);
    assert.ok(maxDepth.skipped.some((skip) => skip.reason === 'max-depth'));

    const expired = { ...discovery(), deadline: Date.now() - 1 };
    scanSearchSources([{ root, label: 'test' }], expired);
    assert.ok(expired.skipped.some((skip) => skip.reason === 'max-duration'));

    const unreadable = tempRoot();
    mkdirSync(join(unreadable, 'locked'));
    writeFileSync(join(unreadable, 'locked', 'x.md'), 'x');
    chmodSync(join(unreadable, 'locked'), 0o000);
    const readError = discovery();
    try {
      scanSearchSources([{ root: unreadable, label: 'test' }], readError);
      assert.ok(readError.skipped.some((skip) => skip.reason === 'read-error'));
    } finally {
      chmodSync(join(unreadable, 'locked'), 0o700);
    }

    const missing = discovery();
    scanSearchSources([{ root: join(root, 'absent'), label: 'test' }], missing);
    assert.deepEqual(missing.candidates, []);

    const fifoRoot = tempRoot();
    execFileSync('mkfifo', [join(fifoRoot, 'pipe')]);
    const special = discovery();
    scanSearchSources([{ root: join(fifoRoot, 'pipe'), label: 'test' }], special);
    assert.deepEqual(special.candidates, []);

    const symlinkRoot = tempRoot();
    symlinkSync(root, join(symlinkRoot, 'alias'));
    const linked = discovery();
    scanSearchSources([{ root: join(symlinkRoot, 'alias'), label: 'test' }], linked);
    assert.ok(linked.skipped.some((skip) => skip.reason === 'symlink'));
  },
);

const auditBase = {
  traceId: 'trace-1',
  timestamp: '2026-11-29T00:00:00.000Z',
  operation: 'tool',
  action: 'read',
  policyDecision: 'allowed',
  policyVersion: 'v1',
  durationMs: 10,
  outcome: 'completed',
  artifactDigests: [`sha256:${'a'.repeat(64)}`],
};

test('audit events reject invalid identifiers, enums, timestamps and digests', () => {
  assert.equal(validateAuditEvent(auditBase, 'codex').schemaVersion, 1);
  assert.throws(
    () => validateAuditEvent({ ...auditBase, durationMs: undefined as never }, 'codex'),
    /durationMs is invalid/,
  );
  assert.throws(
    () => validateAuditEvent({ ...auditBase, operation: 'bogus' }, 'codex'),
    /operation is invalid/,
  );
  assert.throws(
    () => validateAuditEvent({ ...auditBase, policyDecision: 'bogus' }, 'codex'),
    /policyDecision is invalid/,
  );
  assert.throws(
    () => validateAuditEvent({ ...auditBase, outcome: 'bogus' }, 'codex'),
    /outcome is invalid/,
  );
  assert.throws(
    () => validateAuditEvent({ ...auditBase, timestamp: '2026-11-29' }, 'codex'),
    /canonical ISO-8601/,
  );
  assert.throws(
    () => validateAuditEvent({ ...auditBase, artifactDigests: ['bad'] }, 'codex'),
    /artifactDigests are invalid/,
  );
  assert.throws(() => validateAuditEvent(auditBase, 'bad adapter!'), /adapter is invalid/);
  assert.throws(
    () => validateAuditEvent({ ...auditBase, inputTokens: 1.5 }, 'codex'),
    /inputTokens is invalid/,
  );

  const stored = validateAuditEvent(auditBase, 'codex');
  assert.deepEqual(validateStoredAuditEvent(stored), stored);
  assert.throws(() => validateStoredAuditEvent(null), /plain object/);
  assert.throws(() => validateStoredAuditEvent(Object.create(null)), /plain object/);
  assert.throws(() => validateStoredAuditEvent({ ...stored, extra: 1 }), /unknown key/);
  const { traceId: _traceId, ...missing } = stored;
  assert.throws(() => validateStoredAuditEvent(missing), /missing key/);
  assert.throws(
    () => validateStoredAuditEvent({ ...stored, schemaVersion: 2 }),
    /unsupported schemaVersion/,
  );
});

test('task reads fail closed on invalid JSON and redact secret-bearing diagnostics', () => {
  const { project, runtime } = taskProjectFixture();
  initTask(
    runtime,
    { project, id: 'broken', objective: 'Broken', acceptance: ['Done'] },
    capturedIo(),
  );
  const taskRoot = resolveTaskRoot(runtime, project);
  writeFileSync(taskPath(project, 'broken', taskRoot), '{broken');
  assert.throws(() => readTask(project, 'broken', taskRoot), /Invalid task JSON/);
  assert.throws(() => readTaskRecordOnly(project, 'broken', taskRoot), /Invalid task JSON/);
  assert.throws(() => readTaskRecordOnly(project, 'absent', taskRoot), /Task does not exist/);
  assert.equal(taskBelongsToCheckout(project, 'absent', taskRoot), false);
  assert.equal(taskBelongsToCheckout(project, 'broken', taskRoot), true);

  initTask(
    runtime,
    { project, id: 'foreign', objective: 'Foreign', acceptance: ['Done'] },
    capturedIo(),
  );
  const foreignPath = taskPath(project, 'foreign', taskRoot);
  const foreign = JSON.parse(readFileSync(foreignPath, 'utf8'));
  foreign.projectRoot = join(project, '..', 'elsewhere');
  writeFileSync(foreignPath, `${JSON.stringify(foreign, null, 2)}\n`);
  assert.equal(taskBelongsToCheckout(project, 'foreign', taskRoot), false);
  const noRoot = { ...foreign };
  delete noRoot.projectRoot;
  writeFileSync(foreignPath, `${JSON.stringify(noRoot, null, 2)}\n`);
  assert.equal(taskBelongsToCheckout(project, 'foreign', taskRoot), true);

  // A secret-bearing store path redacts the read diagnostic.
  const secretRoot = join(tempRoot(), 'AKIAIOSFODNN7EXAMPLE');
  mkdirSync(join(secretRoot, 'working', 'hidden'), { recursive: true });
  const secretLedger = join(secretRoot, 'working', 'hidden', 'task.json');
  writeFileSync(secretLedger, '{}');
  chmodSync(secretLedger, 0o000);
  try {
    assert.throws(() => readTask(project, 'hidden', secretRoot), /diagnostic redacted/);
  } finally {
    chmodSync(secretLedger, 0o600);
  }

  // Progress byte budget is enforced before any write.
  initTask(runtime, { project, id: 'big', objective: 'Big', acceptance: ['Done'] }, capturedIo());
  const bigPath = taskPath(project, 'big', taskRoot);
  const big = JSON.parse(readFileSync(bigPath, 'utf8'));
  assert.throws(
    () =>
      writeTaskWithProgress(
        bigPath,
        big,
        join(taskRoot, 'working', 'big', 'progress.md'),
        'x'.repeat(2 * 1024 * 1024 + 1),
        capturedIo(),
        taskRoot,
      ),
    /progress byte budget exceeded/,
  );
});

test('git backup state and remote URLs fail closed on every invalid shape', () => {
  const root = tempRoot();
  const runtime = harnessRuntime(root);
  const projectId = 'prj_11111111-1111-4111-8111-111111111111';
  assert.equal(readGitBackupState(runtime.stateRoot, projectId), undefined);

  const state = initialGitBackupState(projectId, 'https://example.com/Team/Repo.git');
  writeGitBackupState(runtime.stateRoot, state);
  assert.deepEqual(readGitBackupState(runtime.stateRoot, projectId), state);

  assert.equal(normalizeRemoteUrl('https://example.com/x.git'), 'https://example.com/x.git');
  assert.throws(() => normalizeRemoteUrl(''), /non-empty URL or absolute path/);
  assert.throws(() => normalizeRemoteUrl('a b'), /non-empty URL or absolute path/);
  assert.throws(() => normalizeRemoteUrl('not-a-url'), /URL or absolute path/);
  assert.throws(() => normalizeRemoteUrl('ftp://example.com/x'), /credentials, query, or fragment/);
  const credentialUrl = ['https://user', 'pass@example.com/x'].join(':');
  assert.throws(() => normalizeRemoteUrl(credentialUrl), /credentials, query, or fragment/);
  assert.throws(
    () => normalizeRemoteUrl('https://example.com/x?q=1'),
    /credentials, query, or fragment/,
  );

  const configPath = join(backupRegistryRoot(runtime.stateRoot), 'git', `${projectId}.json`);
  const tamper = (value: unknown) => writeFileSync(configPath, JSON.stringify(value));
  tamper({ ...state, schemaVersion: 1 });
  assert.throws(
    () => readGitBackupState(runtime.stateRoot, projectId),
    (error: unknown) => isUnsupportedSchemaError(error),
  );
  tamper(null);
  assert.throws(() => readGitBackupState(runtime.stateRoot, projectId), /Invalid Git backup state/);
  tamper({ ...state, enabled: 'yes' });
  assert.throws(() => readGitBackupState(runtime.stateRoot, projectId), /Invalid Git backup state/);
  tamper({ ...state, lastSuccess: 'bad' });
  assert.throws(
    () => readGitBackupState(runtime.stateRoot, projectId),
    /Invalid Git backup success/,
  );
  tamper({ ...state, lastSuccess: { sourceDigest: 'bad' } });
  assert.throws(
    () => readGitBackupState(runtime.stateRoot, projectId),
    /Invalid Git backup success/,
  );
  tamper({ ...state, lastAttempt: 'bad' });
  assert.throws(
    () => readGitBackupState(runtime.stateRoot, projectId),
    /Invalid Git backup attempt/,
  );
  tamper({ ...state, lastAttempt: { runId: 'bad!' } });
  assert.throws(
    () => readGitBackupState(runtime.stateRoot, projectId),
    /Invalid Git backup attempt/,
  );
  tamper({ ...state, pendingPublication: 'bad' });
  assert.throws(
    () => readGitBackupState(runtime.stateRoot, projectId),
    /Invalid Git backup pending publication/,
  );
  tamper({ ...state, pendingPublication: { bundleId: 42 } });
  assert.throws(
    () => readGitBackupState(runtime.stateRoot, projectId),
    /Invalid Git backup pending publication/,
  );
});

test.skipIf(process.platform === 'win32')(
  'workspace digest reports special files, read failures and byte budgets',
  () => {
    const repo = tempRoot();
    execFileSync('git', ['-C', repo, 'init', '-q']);
    execFileSync('mkfifo', [join(repo, 'pipe')]);
    const special = workspaceDigest(repo, { deadline: Date.now() + 10_000, exhausted: false });
    assert.equal(special.status, 'ok');
    assert.ok(special.digest);

    const unreadable = tempRoot();
    execFileSync('git', ['-C', unreadable, 'init', '-q']);
    writeFileSync(join(unreadable, 'locked.txt'), 'secret');
    chmodSync(join(unreadable, 'locked.txt'), 0o000);
    const failed = workspaceDigest(unreadable, { deadline: Date.now() + 10_000, exhausted: false });
    assert.equal(failed.status, 'unavailable');
    assert.match(failed.reason ?? '', /Workspace digest unavailable/);
    chmodSync(join(unreadable, 'locked.txt'), 0o600);

    const big = tempRoot();
    execFileSync('git', ['-C', big, 'init', '-q']);
    writeFileSync(join(big, 'big.bin'), Buffer.alloc(33 * 1024 * 1024, 1));
    const exhausted = workspaceDigest(big, { deadline: Date.now() + 60_000, exhausted: false });
    assert.equal(exhausted.status, 'budget-exhausted');
    assert.match(exhausted.reason ?? '', /byte budget exhausted/);

    // The local fallback reports structurally; errors are never a silent null.
    const absent = localWorkspaceDigest(join(repo, 'absent'));
    assert.equal(absent.status, 'unavailable');
    assert.equal(absent.digest, null);
    assert.ok(absent.reason);
    const blocked = tempRoot();
    mkdirSync(join(blocked, 'locked'));
    chmodSync(join(blocked, 'locked'), 0o000);
    try {
      const blockedReport = localWorkspaceDigest(blocked);
      assert.equal(blockedReport.status, 'unavailable');
      assert.equal(blockedReport.digest, null);
      assert.ok(blockedReport.reason);
    } finally {
      chmodSync(join(blocked, 'locked'), 0o700);
    }
  },
);
