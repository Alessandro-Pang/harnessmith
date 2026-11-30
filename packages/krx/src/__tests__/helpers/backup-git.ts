import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../../cli.js';
import { projectNamespace } from '../../lib/memory/storage/memory-identity.js';
import {
  initializeProjectStorage,
  withStorageTransaction,
} from '../../lib/memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../lib/memory/storage/write/write-validated.js';
import { capturedIo, harnessRuntime } from './harness.js';
import { testDocument } from './memory-storage.js';

const roots: string[] = [];

export function cleanupBackupGitRoots(): void {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
}

export function backupGitFixture() {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-backup-git-'));
  roots.push(root);
  const runtime = harnessRuntime(root, { projectMemoryStore: join(root, 'central-store') });
  const projectRoot = join(root, 'source');
  mkdirSync(projectRoot, { recursive: true });
  const initialized = initializeProjectStorage(runtime, projectRoot);
  const namespace = projectNamespace(initialized.projectId);
  const input = testDocument(
    namespace,
    { kind: 'distilled', retention: 'durable', title: 'Git backup finding' },
    '# 结论\n\nVersion one.\n',
  );
  const outcome = withStorageTransaction(runtime, projectRoot, ({ root: memRoot, db, now }) =>
    writeValidatedDocument(memRoot, db, input, { now }),
  );
  if (outcome.status !== 'committed') throw new Error('Git fixture seed failed');
  return {
    root,
    runtime,
    projectRoot,
    projectId: initialized.projectId,
    memoryId: outcome.memoryId,
    memoryRoot: initialized.root,
  };
}

export function backupGitCommand(runtime: ReturnType<typeof harnessRuntime>, args: string[]) {
  const io = capturedIo();
  const exitCode = runCli(args, { runtime, io });
  if (exitCode !== 0) throw new Error(io.errors.join('\n') || `Command failed: ${args.join(' ')}`);
  return JSON.parse(io.logs.join('\n')) as Record<string, unknown>;
}
