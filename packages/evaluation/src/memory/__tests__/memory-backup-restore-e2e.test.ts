/**
 * Deterministic end-to-end backup loop against the real working-tree Runtime:
 *
 *   backup export → store loss (deletion/tamper) → proposal-gated authorized
 *   restore → memory check + independent DB/body equality + recall.
 *
 * Known-bad checks prove: plan-only restore never writes, apply requires both
 * --proposal and --yes, a stale proposal id fails closed, and a tampered bundle
 * is rejected by inspect and restore without touching the live store. Restore
 * equality is asserted byte-for-byte through the independent read-only oracle,
 * never from the restore command's self-report. No model, no network, no remote.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { readMemoryStore } from '../state/memory-db-reader.js';
import { captureActiveInput, createRuntimeFixture } from './support/memory-runtime-fixture.js';

const constraintText = '这个仓库以后所有变更都先跑定向测试再给结论。';
const replacementText = '这个仓库以后所有变更都必须先跑完整测试再发布。';

interface BackupResource {
  path: string;
  role: string;
  sha256: string;
}
interface BackupManifest {
  format: string;
  schemaVersion: number;
  scope: string;
  bundleDigest: string;
  resources: BackupResource[];
  project?: { projectId: string };
}

function manifestOf(value: Record<string, unknown>): BackupManifest {
  assert.equal(value.format, 'kyrbis-project-backup');
  assert.equal(value.schemaVersion, 2);
  assert.ok(Array.isArray(value.resources));
  return value as unknown as BackupManifest;
}

test('export → deletion → authorized restore closes the loop with byte-identical records', {
  timeout: 120_000,
}, () => {
  const fixture = createRuntimeFixture();
  // Durable capture is proposal-first; the backup loop needs active records, so
  // each seed is explicitly activated through the real `memory activate` CLI.
  const firstId = captureActiveInput(fixture, constraintText, 'seed-a').memoryId;
  const secondId = captureActiveInput(fixture, replacementText, 'seed-b').memoryId;
  const before = fixture.store();
  const original = [firstId, secondId].map((id) => {
    const row = before.documents.find((document) => document.memory_id === id);
    assert.ok(row);
    return {
      id,
      contentDigest: row.content_digest,
      bodyPath: row.body_path,
      bodySha256: before.bodies[row.body_path]?.sha256,
    };
  });

  // Consent boundary: input records are sensitive history; the default durable
  // export must not carry them, and full history requires explicit consent.
  const defaultBundle = join(fixture.home, 'default-bundle');
  const defaultExport = manifestOf(
    fixture.json(['backup', 'export', fixture.repo, '--output', defaultBundle, '--json']),
  );
  for (const record of original) {
    assert.ok(
      !defaultExport.resources.some((resource) => resource.path.includes(record.id)),
      'durable export must not include sensitive input history without consent',
    );
  }
  const unconsented = fixture.run([
    'backup',
    'export',
    fixture.repo,
    '--output',
    join(fixture.home, 'no-consent'),
    '--profile',
    'full',
    '--json',
  ]);
  assert.notEqual(unconsented.exitCode, 0);
  assert.match(unconsented.stderr, /include-sensitive/u);

  // Export creates a create-only bundle outside the memory root.
  const bundle = join(fixture.home, 'bundle');
  const exported = manifestOf(
    fixture.json([
      'backup',
      'export',
      fixture.repo,
      '--output',
      bundle,
      '--profile',
      'full',
      '--include-sensitive',
      '--json',
    ]),
  );
  assert.equal(exported.scope, 'project');
  for (const record of original) {
    assert.ok(
      exported.resources.some((resource) => resource.path.includes(record.id)),
      `bundle must carry record ${record.id}`,
    );
  }
  const inspected = manifestOf(fixture.json(['backup', 'inspect', bundle, '--json']));
  assert.equal(inspected.bundleDigest, exported.bundleDigest);

  // Simulate device loss: the whole managed central root and its checkout
  // projection disappear. The stale binding must fail closed, never be read.
  const liveDb = join(fixture.repo, '.agent-docs', 'metadata.sqlite');
  rmSync(fixture.projectRoot(), { recursive: true, force: true });
  rmSync(join(fixture.repo, '.agent-docs'), { force: true });
  assert.ok(!existsSync(liveDb));
  const brokenCheck = fixture.run(['memory', 'check', fixture.repo, '--json']);
  assert.notEqual(brokenCheck.exitCode, 0, 'check must fail closed after store loss');
  // Known-bad: restore into the conflicting stale context is refused outright.
  const conflict = fixture.run(['backup', 'restore', bundle, '--project', fixture.repo, '--json']);
  assert.notEqual(conflict.exitCode, 0);
  assert.match(conflict.stderr, /conflict/u);

  // Recovery happens on a fresh checkout that adopts the bundle identity.
  const recovered = join(fixture.home, 'recovered-repo');
  mkdirSync(recovered);
  const git = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: recovered, encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  const projectId = exported.project?.projectId;
  assert.ok(projectId);
  const recoveredDb = join(
    fixture.home,
    '.kyrbis',
    'project-memory',
    'projects',
    projectId,
    'agent-docs',
    'metadata.sqlite',
  );

  // Known-bad 1: a plan-only restore is a proposal, never a write.
  const plan = fixture.json(['backup', 'restore', bundle, '--project', recovered, '--json']);
  const proposalId = plan.proposalId as string;
  assert.equal(typeof proposalId, 'string');
  assert.ok(Array.isArray(plan.records));
  assert.ok(!existsSync(recoveredDb), 'plan-only restore must not create the store');
  assert.ok(!existsSync(join(recovered, '.agent-docs')));

  // Known-bad 2: apply requires both --proposal and --yes.
  const halfAuth = fixture.run([
    'backup',
    'restore',
    bundle,
    '--project',
    recovered,
    '--proposal',
    proposalId,
    '--json',
  ]);
  assert.notEqual(halfAuth.exitCode, 0);
  assert.ok(!existsSync(recoveredDb));

  // Known-bad 3: a well-formed but stale/forged proposal id fails closed without
  // writing. (A malformed id is rejected even earlier as an invalid proposal id.)
  const malformed = fixture.run([
    'backup',
    'restore',
    bundle,
    '--project',
    recovered,
    '--proposal',
    'proposal_forged',
    '--yes',
    '--json',
  ]);
  assert.notEqual(malformed.exitCode, 0);
  assert.match(malformed.stderr, /Invalid restore proposal ID/u);
  const forged = fixture.run([
    'backup',
    'restore',
    bundle,
    '--project',
    recovered,
    '--proposal',
    `sha256:${'f'.repeat(64)}`,
    '--yes',
    '--json',
  ]);
  assert.notEqual(forged.exitCode, 0);
  assert.match(forged.stderr, /stale, changed, or no longer applicable/u);
  // A rejected proposal may leave an empty initialized root, but must never
  // restore any durable record.
  const forgedStore = readMemoryStore(
    join(fixture.home, '.kyrbis', 'project-memory', 'projects', projectId, 'agent-docs'),
  );
  assert.deepEqual(forgedStore.documents, [], 'a rejected proposal must not restore any record');

  // Authorized apply restores the records; check and the oracle must agree.
  const applied = fixture.json([
    'backup',
    'restore',
    bundle,
    '--project',
    recovered,
    '--proposal',
    proposalId,
    '--yes',
    '--json',
  ]);
  assert.equal(applied.status, 'complete');
  assert.equal(applied.proposalId, proposalId);
  assert.equal(applied.projectId, projectId);
  // Re-establish the checkout projection on the fresh device, then verify.
  fixture.checked(['init', 'project', recovered, '--projection']);
  assert.equal(fixture.json(['memory', 'check', recovered, '--json']).valid, true);
  const restored = readMemoryStore(realpathSync(join(recovered, '.agent-docs')));
  for (const record of original) {
    const row = restored.documents.find((document) => document.memory_id === record.id);
    assert.ok(row, `restored store must contain ${record.id}`);
    assert.equal(row.content_digest, record.contentDigest);
    assert.equal(row.body_path, record.bodyPath);
    assert.equal(row.status, 'active');
    const body = restored.bodies[row.body_path];
    assert.ok(body?.present);
    assert.equal(body.sha256, record.bodySha256, 'restore must be byte-identical');
  }

  // The restored record is recallable again through the real search path.
  const recall = fixture.run([
    'memory',
    'search',
    recovered,
    '定向测试',
    '--mode',
    'scan',
    '--json',
  ]);
  assert.equal(recall.exitCode, 0);
  const report = JSON.parse(recall.stdout) as { matches: Array<{ memoryId: string }> };
  assert.ok(report.matches.some((match) => match.memoryId === firstId));

  // Replaying the same authorized proposal is idempotent, never a duplicate write.
  const replay = fixture.json([
    'backup',
    'restore',
    bundle,
    '--project',
    recovered,
    '--proposal',
    proposalId,
    '--yes',
    '--json',
  ]);
  assert.equal(replay.status, 'complete');
  const afterReplay = readMemoryStore(realpathSync(join(recovered, '.agent-docs')));
  assert.equal(afterReplay.documents.length, restored.documents.length);
  for (const record of original) {
    const row = afterReplay.documents.find((document) => document.memory_id === record.id);
    assert.ok(row);
    assert.equal(row.content_digest, record.contentDigest);
    assert.equal(afterReplay.bodies[row.body_path]?.sha256, record.bodySha256);
  }
});

test('tampered or incomplete bundles are rejected without touching the live store', {
  timeout: 120_000,
}, () => {
  const fixture = createRuntimeFixture();
  const id = captureActiveInput(fixture, constraintText, 'seed').memoryId;
  const durableBefore = fixture.reader.snapshot('project');
  const bundle = join(fixture.home, 'tamper-bundle');
  const exported = manifestOf(
    fixture.json([
      'backup',
      'export',
      fixture.repo,
      '--output',
      bundle,
      '--profile',
      'full',
      '--include-sensitive',
      '--json',
    ]),
  );
  const bodyResource = exported.resources.find(
    (resource) => resource.path.includes(id) && resource.path.endsWith('.md'),
  );
  assert.ok(bodyResource, 'export must carry the record body as a resource');
  const bodyFile = join(bundle, 'resources', bodyResource.path);

  // Tamper the body bytes: inspect and restore must both fail on the digest.
  appendFileSync(bodyFile, '\n tampered结论\n');
  const tamperedInspect = fixture.run(['backup', 'inspect', bundle, '--json']);
  assert.notEqual(tamperedInspect.exitCode, 0);
  assert.match(tamperedInspect.stderr, /digest mismatch/u);
  const tamperedPlan = fixture.run([
    'backup',
    'restore',
    bundle,
    '--project',
    fixture.repo,
    '--json',
  ]);
  assert.notEqual(tamperedPlan.exitCode, 0);
  assert.deepEqual(fixture.reader.snapshot('project'), durableBefore);

  // A missing resource is equally rejected; the live store stays untouched.
  rmSync(bodyFile);
  const missingInspect = fixture.run(['backup', 'inspect', bundle, '--json']);
  assert.notEqual(missingInspect.exitCode, 0);
  assert.deepEqual(fixture.reader.snapshot('project'), durableBefore);
  assert.equal(fixture.json(['memory', 'check', fixture.repo, '--json']).valid, true);
});
