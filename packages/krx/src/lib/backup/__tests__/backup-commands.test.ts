import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import {
  bindSyncTarget,
  bundleFromStorage,
  recordPairResources,
  seedStorageFinding,
  syncFixture,
  writeSyncBundle,
} from '../../../__tests__/helpers/backup-sync.js';
import { capturedIo, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import { globalStorageFixture } from '../../../__tests__/helpers/memory-storage.js';
import {
  backupDisableCommand,
  backupEnableCommand,
  backupExportCommand,
  backupExportGlobalCommand,
  backupInspectCommand,
  backupRemoteSetCommand,
  backupRestoreCommand,
  backupRunCommand,
  backupStatusCommand,
} from '../../../commands/backup/backup.js';
import { writeGlobalShared } from '../../memory/shared/global-shared-writer.js';

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'krx-backup-commands-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('export commands validate the profile and render text and JSON manifests', () => {
  const { runtime, sourceRoot, root } = syncFixture();
  seedStorageFinding(runtime, sourceRoot);
  assert.throws(
    () =>
      backupExportCommand(
        runtime,
        { project: sourceRoot, output: join(root, 'bad'), profile: 'bogus' },
        capturedIo(),
      ),
    /Unsupported backup profile/,
  );
  const text = capturedIo();
  backupExportCommand(
    runtime,
    { project: sourceRoot, output: join(root, 'bundle-text'), profile: 'durable' },
    text,
  );
  assert.match(text.logs.join('\n'), /Exported \d+ resources to /);

  const json = capturedIo();
  backupExportCommand(
    runtime,
    { project: sourceRoot, output: join(root, 'bundle-json'), profile: 'durable', json: true },
    json,
  );
  const manifest = JSON.parse(json.logs.join('\n')) as {
    schemaVersion: number;
    bundleDigest: string;
  };
  assert.equal(manifest.schemaVersion, 2);

  const inspectText = capturedIo();
  backupInspectCommand(runtime, { bundle: join(root, 'bundle-json') }, inspectText);
  assert.match(inspectText.logs.join('\n'), /Valid backup: sha256:/);
  const inspectJson = capturedIo();
  backupInspectCommand(runtime, { bundle: join(root, 'bundle-json'), json: true }, inspectJson);
  assert.equal(JSON.parse(inspectJson.logs.join('\n')).bundleDigest, manifest.bundleDigest);
  assert.throws(
    () => backupInspectCommand(runtime, { bundle: join(root, 'absent') }, capturedIo()),
    /manifest/i,
  );
});

test('global export validates the profile and carries shared findings', () => {
  const { runtime, globalRoot } = globalStorageFixture();
  writeGlobalShared(
    runtime,
    {
      kind: 'finding',
      title: 'Shared finding',
      conclusion: 'Shared conclusion.',
      rationale: 'Because.',
      application: 'Use it.',
      evidence: ['Command suite.'],
      sourceRefs: ['test:fixture'],
      sourceProject: 'prj_source',
    },
    { log() {}, error() {} },
  );
  assert.throws(
    () =>
      backupExportGlobalCommand(
        runtime,
        { output: join(globalRoot, 'bad'), profile: 'bogus' },
        capturedIo(),
      ),
    /Unsupported backup profile/,
  );
  const root = tempRoot();
  const text = capturedIo();
  backupExportGlobalCommand(
    runtime,
    { output: join(root, 'global-text'), profile: 'durable' },
    text,
  );
  assert.match(text.logs.join('\n'), /Exported \d+ global resources to /);
  const json = capturedIo();
  backupExportGlobalCommand(
    runtime,
    { output: join(root, 'global-json'), profile: 'durable', json: true },
    json,
  );
  const manifest = JSON.parse(json.logs.join('\n')) as { scope: string; resources: unknown[] };
  assert.equal(manifest.scope, 'global');
  assert.ok(manifest.resources.length > 0);
});

test('restore command enforces its mutually exclusive input contract', () => {
  const { runtime, root } = syncFixture();
  const io = capturedIo();
  assert.throws(
    () => backupRestoreCommand(runtime, { project: root }, io),
    /exactly one bundle path or --from/,
  );
  assert.throws(
    () => backupRestoreCommand(runtime, { bundle: 'b', from: 'f', project: root }, io),
    /exactly one bundle path or --from/,
  );
  assert.throws(
    () => backupRestoreCommand(runtime, { from: 'https://example.com/repo.git' }, io),
    /Git restore requires --device/,
  );
  assert.throws(
    () => backupRestoreCommand(runtime, { bundle: 'b', global: true, project: root }, io),
    /Global restore takes a local bundle only/,
  );
  assert.throws(
    () => backupRestoreCommand(runtime, { from: 'f', device: 'd', global: true }, io),
    /Global restore takes a local bundle only/,
  );
  assert.throws(
    () => backupRestoreCommand(runtime, { bundle: 'b' }, io),
    /--project <path> or --global/,
  );
  assert.throws(
    () => backupRestoreCommand(runtime, { bundle: 'b', project: root, yes: true }, io),
    /requires both --proposal/,
  );
  assert.throws(
    () => backupRestoreCommand(runtime, { bundle: 'b', project: root, proposal: 'p' }, io),
    /requires both --proposal/,
  );
  assert.throws(
    () => backupRestoreCommand(runtime, { bundle: 'b', global: true, yes: true }, io),
    /requires both --proposal/,
  );
  assert.throws(
    () => backupRestoreCommand(runtime, { bundle: 'b', global: true, proposal: 'p' }, io),
    /requires both --proposal/,
  );
});

test('restore command plans and applies project and global bundles', () => {
  const { runtime, targetRuntime, sourceRoot, targetRoot, root } = syncFixture();
  seedStorageFinding(runtime, sourceRoot);
  const bundleRoot = join(root, 'bundle');
  bundleFromStorage(runtime, sourceRoot, bundleRoot);
  bindSyncTarget(targetRuntime, targetRoot, bundleRoot);

  const planIo = capturedIo();
  backupRestoreCommand(
    targetRuntime,
    { bundle: bundleRoot, project: targetRoot, json: true },
    planIo,
  );
  const plan = JSON.parse(planIo.logs.join('\n')) as { proposalId: string };
  assert.match(plan.proposalId, /^sha256:/);
  const planText = capturedIo();
  backupRestoreCommand(targetRuntime, { bundle: bundleRoot, project: targetRoot }, planText);
  assert.match(planText.logs.join('\n'), /Restore proposal: sha256:/);

  const applyIo = capturedIo();
  backupRestoreCommand(
    targetRuntime,
    { bundle: bundleRoot, project: targetRoot, proposal: plan.proposalId, yes: true, json: true },
    applyIo,
  );
  const applied = JSON.parse(applyIo.logs.join('\n')) as {
    status: string;
    importedPaths: string[];
  };
  assert.equal(applied.status, 'complete');
  const applyText = capturedIo();
  backupRestoreCommand(
    targetRuntime,
    { bundle: bundleRoot, project: targetRoot, proposal: plan.proposalId, yes: true },
    applyText,
  );
  assert.match(applyText.logs.join('\n'), /Restored \d+ resources/);

  // Global restore through the same command surface.
  const memoryId = 'mem_0123456789abcdef0123456789abcdef';
  const pair = recordPairResources('global', memoryId);
  const globalBundle = join(root, 'global-bundle');
  writeSyncBundle(globalBundle, pair, { scope: 'global' });
  const globalRuntime = harnessRuntime(join(root, 'global-device'), {
    projectMemoryStore: join(root, 'global-store'),
  });
  const globalPlanIo = capturedIo();
  backupRestoreCommand(
    globalRuntime,
    { bundle: globalBundle, global: true, json: true },
    globalPlanIo,
  );
  const globalPlan = JSON.parse(globalPlanIo.logs.join('\n')) as { proposalId: string };
  const globalPlanText = capturedIo();
  backupRestoreCommand(globalRuntime, { bundle: globalBundle, global: true }, globalPlanText);
  assert.match(globalPlanText.logs.join('\n'), /Global restore proposal: sha256:/);
  const globalApplyIo = capturedIo();
  backupRestoreCommand(
    globalRuntime,
    { bundle: globalBundle, global: true, proposal: globalPlan.proposalId, yes: true, json: true },
    globalApplyIo,
  );
  const globalApplied = JSON.parse(globalApplyIo.logs.join('\n')) as { importedPaths: string[] };
  assert.ok(globalApplied.importedPaths.length > 0);
  const globalApplyText = capturedIo();
  backupRestoreCommand(
    globalRuntime,
    { bundle: globalBundle, global: true, proposal: globalPlan.proposalId, yes: true },
    globalApplyText,
  );
  assert.match(globalApplyText.logs.join('\n'), /Restored \d+ global records/);
});

test('git backup commands configure, enable, run, report and disable', () => {
  const root = tempRoot();
  const runtime = harnessRuntime(root, { projectMemoryStore: join(root, 'central-store') });
  const projectRoot = join(root, 'source');
  mkdirSync(projectRoot, { recursive: true });
  seedStorageFinding(runtime, projectRoot);
  const remote = join(root, 'backup.git');
  execFileSync('git', ['init', '--bare', '-q', remote]);

  const remoteIo = capturedIo();
  backupRemoteSetCommand(runtime, { url: remote, project: projectRoot, json: true }, remoteIo);
  const configured = JSON.parse(remoteIo.logs.join('\n')) as { projectId: string };
  assert.match(configured.projectId, /^prj_/);
  const remoteText = capturedIo();
  backupRemoteSetCommand(runtime, { url: remote, project: projectRoot }, remoteText);
  assert.match(remoteText.logs.join('\n'), /Configured Git backup remote for prj_/);

  assert.throws(
    () => backupEnableCommand(runtime, { project: projectRoot, profile: 'bogus' }, capturedIo()),
    /Unsupported backup profile/,
  );
  const enableIo = capturedIo();
  backupEnableCommand(runtime, { project: projectRoot, json: true }, enableIo);
  assert.ok(JSON.parse(enableIo.logs.join('\n')).projectId);
  const enableText = capturedIo();
  backupEnableCommand(runtime, { project: projectRoot }, enableText);
  assert.match(enableText.logs.join('\n'), /Enabled Git backup for prj_/);

  const runIo = capturedIo();
  backupRunCommand(runtime, { project: projectRoot, json: true }, runIo);
  const run = JSON.parse(runIo.logs.join('\n')) as { action: string; ref: string };
  assert.ok(run.ref);
  const runText = capturedIo();
  backupRunCommand(runtime, { project: projectRoot }, runText);
  assert.match(runText.logs.join('\n'), /Git backup .*: /);

  const statusIo = capturedIo();
  backupStatusCommand(runtime, { project: projectRoot, json: true }, statusIo);
  assert.ok('drift' in (JSON.parse(statusIo.logs.join('\n')) as object));
  const statusText = capturedIo();
  backupStatusCommand(runtime, { project: projectRoot }, statusText);
  assert.match(statusText.logs.join('\n'), /Git backup drift: /);

  const disableIo = capturedIo();
  backupDisableCommand(runtime, { project: projectRoot, json: true }, disableIo);
  assert.ok(JSON.parse(disableIo.logs.join('\n')).projectId);
  const disableText = capturedIo();
  backupDisableCommand(runtime, { project: projectRoot }, disableText);
  assert.match(disableText.logs.join('\n'), /Disabled Git backup for prj_/);
});
