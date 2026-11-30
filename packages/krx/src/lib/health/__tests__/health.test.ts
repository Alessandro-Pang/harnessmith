import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import {
  capturedIo,
  harnessRuntime,
  sourceHarnessRoot,
} from '../../../__tests__/helpers/harness.js';
import { testDocument } from '../../../__tests__/helpers/memory-storage.js';
import { runCli } from '../../../cli.js';
import {
  assertRuntimeCanMutate,
  resolveRuntimeIdentity,
  verifyRuntimeIdentity,
} from '../../../runtime.js';
import { initializeStorageRoot } from '../../memory/storage/storage-layout.js';
import { withStorageTransaction } from '../../memory/storage/storage-transaction.js';
import { writeValidatedDocument } from '../../memory/storage/write/write-validated.js';
import { createHealthReport } from '../health.js';

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-health-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function legacyInstallContext(harnessHome: string, root: string): string {
  return JSON.stringify({
    version: 2,
    harnessHome,
    agentsHome: join(root, 'agents'),
    instructionFiles: [join(harnessHome, 'entry', 'AGENTS.md')],
    stateHome: join(harnessHome, 'state'),
    memoryHome: join(root, 'memory'),
    personalHome: join(root, 'personal'),
    repositoryRoot: join(root, 'repositories'),
    owner: 'test-owner',
  });
}

test('runtime identity fails closed outside a verified package and no longer consumes install contexts', () => {
  const root = temporaryRoot();
  const missing = resolveRuntimeIdentity(root);
  assert.equal(missing.kind, 'invalid');
  assert.match(missing.reason, /No verified Kyrbis package structure/);

  writeFileSync(join(root, 'install-context.json'), '{invalid json\n');
  assert.equal(resolveRuntimeIdentity(root).kind, 'invalid');

  writeFileSync(join(root, 'install-context.json'), legacyInstallContext(root, root));
  assert.equal(resolveRuntimeIdentity(root).kind, 'invalid');
});

test('runtime identity accepts only a complete Kyrbis package skeleton', () => {
  const sourceRoot = temporaryRoot();
  const templateSkill = join(sourceRoot, 'template', 'skills', 'krx-harness');
  mkdirSync(templateSkill, { recursive: true });
  writeFileSync(join(sourceRoot, 'package.json'), '{"name":"kyrbis"}\n');
  const standalone = join(sourceRoot, 'packages', 'krx');
  mkdirSync(join(standalone, 'src'), { recursive: true });
  writeFileSync(join(standalone, 'src', 'runtime.ts'), '// source marker\n');

  assert.equal(resolveRuntimeIdentity(templateSkill).kind, 'invalid');
  writeFileSync(join(templateSkill, 'manifest.json'), '{"schemaVersion":3}\n');
  assert.deepEqual(resolveRuntimeIdentity(standalone), {
    kind: 'standalone',
    source: 'source-tree',
  });
  assert.deepEqual(resolveRuntimeIdentity(templateSkill), {
    kind: 'standalone',
    source: 'source-tree',
  });
});

test('runtime identity does not trust a copied source marker in a managed layout', () => {
  const root = temporaryRoot();
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'runtime.ts'), '// copied marker\n');

  assert.equal(resolveRuntimeIdentity(root).kind, 'invalid');
});

test('health refuses an unverified standalone identity outside the package', () => {
  const root = temporaryRoot();
  const managedRoot = join(root, 'host', 'skills', 'krx-harness');
  mkdirSync(managedRoot, { recursive: true });
  const runtime = harnessRuntime(root, {
    harnessRoot: managedRoot,
    hostAdapter: 'standalone',
    docsRoot: join(managedRoot, 'docs'),
  });

  const installation = createHealthReport(runtime).checks.find(({ id }) => id === 'installation');
  assert.equal(installation?.status, 'failed');
  assert.match(installation?.message ?? '', /runtime identity is not verifiable/i);
});

test('a persisted non-test adapter cannot bypass standalone verification', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root, { hostAdapter: 'hub' });

  const identity = verifyRuntimeIdentity(runtime);
  assert.equal(identity.valid, false);
  assert.throws(() => assertRuntimeCanMutate(runtime), /write commands are disabled/i);
});

test('invalid runtime identity disables CLI write commands but keeps diagnostics available', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root, {
    hostAdapter: 'invalid-identity',
  });

  assert.throws(
    () => runCli(['init', 'global'], { runtime, io: capturedIo() }),
    /write commands are disabled/i,
  );
  assert.equal(existsSync(runtime.memoryHome), false);
  assert.throws(
    () =>
      runCli(
        [
          'task',
          'init',
          '--project',
          root,
          '--id',
          'blocked-write',
          '--objective',
          'must not write',
          '--accept',
          'no write',
        ],
        { runtime, io: capturedIo() },
      ),
    /write commands are disabled/i,
  );
  assert.equal(existsSync(join(root, '.agent-docs')), false);
  assert.equal(runCli(['health', '--json'], { runtime, io: capturedIo() }), 1);
});

test('health passes the bundled standalone package contract without hub records', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root, {
    docsRoot: join(sourceHarnessRoot, 'docs'),
  });
  mkdirSync(runtime.personalHome, { recursive: true });
  writeFileSync(join(runtime.personalHome, 'AGENTS.md'), '# personal\n');
  mkdirSync(join(runtime.harnessHome, '.kyrbis'), { recursive: true });
  writeFileSync(join(runtime.harnessHome, '.kyrbis', 'install.json'), '{legacy hub record}\n');

  const installation = createHealthReport(runtime).checks.find(({ id }) => id === 'installation');
  assert.equal(installation?.status, 'passed');
  assert.match(installation?.message ?? '', /standalone package contract/i);
});

test('health fails when the bundled CLI entry is missing from the package root', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root, {
    distributionRoot: join(root, 'empty-distribution'),
    docsRoot: join(sourceHarnessRoot, 'docs'),
  });
  mkdirSync(runtime.personalHome, { recursive: true });
  writeFileSync(join(runtime.personalHome, 'AGENTS.md'), '# personal\n');

  const installation = createHealthReport(runtime).checks.find(({ id }) => id === 'installation');
  assert.equal(installation?.status, 'failed');
  assert.equal(
    installation?.details?.some((detail) => detail.endsWith(join('dist', 'krx.mjs'))),
    true,
  );
});

test('health fails when the skill manifest or personal rules are missing', () => {
  const root = temporaryRoot();
  const skillRoot = join(root, 'missing-skill');
  const runtime = harnessRuntime(root, {
    harnessRoot: skillRoot,
    docsRoot: join(skillRoot, 'docs'),
  });

  const installation = createHealthReport(runtime).checks.find(({ id }) => id === 'installation');
  assert.equal(installation?.status, 'failed');
  assert.equal(
    installation?.details?.some((detail) => detail.endsWith('manifest.json')),
    true,
  );
  assert.equal(
    installation?.details?.some((detail) => detail.endsWith('AGENTS.md')),
    true,
  );
});

test('health rejects uninitialized global and project memory roots', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root);
  mkdirSync(runtime.memoryHome, { recursive: true });
  const project = join(root, 'project');
  mkdirSync(join(project, '.agent-docs'), { recursive: true });

  const report = createHealthReport(runtime, project);
  const globalMemory = report.checks.find(({ id }) => id === 'global-memory');
  const projectMemory = report.checks.find(({ id }) => id === 'project-memory');
  assert.equal(globalMemory?.status, 'failed');
  assert.match(globalMemory?.message ?? '', /not initialized|occupied/i);
  assert.equal(projectMemory?.status, 'failed');
  assert.match(projectMemory?.message ?? '', /not initialized|occupied|conflict/i);
});

test('health reports an invalid installation manifest without throwing', () => {
  const root = temporaryRoot();
  const skillRoot = join(root, 'skill');
  const runtime = harnessRuntime(root, {
    harnessRoot: skillRoot,
    docsRoot: join(skillRoot, 'docs'),
  });
  mkdirSync(skillRoot, { recursive: true });
  mkdirSync(runtime.personalHome, { recursive: true });
  writeFileSync(join(runtime.personalHome, 'AGENTS.md'), '# personal\n');
  writeFileSync(join(skillRoot, 'manifest.json'), '{invalid json\n');

  const check = createHealthReport(runtime).checks.find(({ id }) => id === 'installation');

  assert.equal(check?.status, 'failed');
  assert.match(check?.message ?? '', /manifest is invalid/i);
});

test('health reports an incompatible installation schema', () => {
  const root = temporaryRoot();
  const skillRoot = join(root, 'skill');
  const runtime = harnessRuntime(root, {
    harnessRoot: skillRoot,
    docsRoot: join(skillRoot, 'docs'),
  });
  mkdirSync(skillRoot, { recursive: true });
  mkdirSync(runtime.personalHome, { recursive: true });
  writeFileSync(join(runtime.personalHome, 'AGENTS.md'), '# personal\n');
  writeFileSync(join(skillRoot, 'manifest.json'), '{}\n');

  const check = createHealthReport(runtime).checks.find(({ id }) => id === 'installation');

  assert.equal(check?.status, 'failed');
  assert.match(check?.message ?? '', /schema is incompatible/i);
});

test('health fails a managed memory root when an active document is not core-reachable', () => {
  const root = temporaryRoot();
  const runtime = harnessRuntime(root);
  initializeStorageRoot(runtime.memoryHome);
  const input = testDocument('global', { title: 'Unreachable active memory' });
  withStorageTransaction(runtime, 'global', ({ root: memoryRoot, db, now }) => {
    writeValidatedDocument(memoryRoot, db, input, { now });
    // Break the derived Core projection: the active row loses its route.
    db.prepare('DELETE FROM core_entries WHERE memory_id = ?').run(input.metadata.memoryId);
  });

  const check = createHealthReport(runtime).checks.find(({ id }) => id === 'global-memory');

  assert.equal(check?.status, 'failed');
  assert.match(check?.message ?? '', /issue/i);
  assert.equal(
    check?.details?.some((detail) => detail.includes('active document not core-reachable')),
    true,
  );
});
