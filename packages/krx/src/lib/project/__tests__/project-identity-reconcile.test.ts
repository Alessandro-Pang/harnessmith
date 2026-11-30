import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { capturedIo, harnessRuntime } from '../../../__tests__/helpers/harness.js';
import {
  projectBindCommand,
  projectListCommand,
  projectReconcileCommand,
  projectStatusCommand,
} from '../../../commands/project/project-identity.js';
import type { Runtime } from '../../../types.js';
import {
  applyProjectReconcile,
  planProjectReconcile,
} from '../../backup/identity/project-reconcile.js';
import { ensureProjectBinding } from '../../memory/project/project-binding.js';
import {
  bindingPath,
  identityPath,
  writeRegistryRecords,
} from '../../memory/project/project-registry-files.js';
import { readProjectRemoteUrls } from '../../workspace/project-remotes.js';
import { ensureCentralProjectContext } from '../project-memory.js';

function fixture(): { root: string; runtime: Runtime; scanRoot: string } {
  const root = mkdtempSync(join(tmpdir(), 'krx-project-identity-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root, { projectMemoryStore: join(root, 'central-store') });
  const scanRoot = join(root, 'checkouts');
  mkdirSync(scanRoot, { recursive: true });
  return { root, runtime, scanRoot };
}

function checkout(scanRoot: string, name: string, remote?: string): string {
  const projectRoot = join(scanRoot, name);
  mkdirSync(projectRoot, { recursive: true });
  execFileSync('git', ['-C', projectRoot, 'init', '-q']);
  if (remote) execFileSync('git', ['-C', projectRoot, 'remote', 'add', 'origin', remote]);
  return projectRoot;
}

function bind(runtime: Runtime, projectRoot: string): string {
  const binding = ensureProjectBinding({
    stateRoot: runtime.stateRoot,
    projectRoot,
    remoteUrls: readProjectRemoteUrls(projectRoot),
  });
  return binding.projectId;
}

test('project list and status report bindings and resolution without writing', () => {
  const { runtime, scanRoot } = fixture();
  const empty = capturedIo();
  projectListCommand(runtime, true, empty);
  assert.deepEqual(JSON.parse(empty.logs.join('\n')), []);

  const bound = checkout(scanRoot, 'bound', 'git@github.com:Team/Example.git');
  const ensured = ensureCentralProjectContext(runtime, bound);
  const projectId = ensured.binding.projectId;
  const listed = capturedIo();
  projectListCommand(runtime, false, listed);
  const bindings = JSON.parse(listed.logs.join('\n')) as Array<{ projectId: string }>;
  assert.equal(bindings.length, 1);
  assert.equal(bindings[0]?.projectId, projectId);

  const status = capturedIo();
  projectStatusCommand(runtime, { project: bound, json: true }, status);
  const report = JSON.parse(status.logs.join('\n')) as {
    resolution: string;
    binding?: { projectId: string };
  };
  assert.equal(report.resolution, 'bound');
  assert.equal(report.binding?.projectId, projectId);

  const unbound = checkout(scanRoot, 'unbound');
  const unboundStatus = capturedIo();
  projectStatusCommand(runtime, { project: unbound }, unboundStatus);
  const unboundReport = JSON.parse(unboundStatus.logs.join('\n')) as { resolution: string };
  assert.notEqual(unboundReport.resolution, 'bound');
});

test('project bind initializes the central context and rejects unknown identities', () => {
  const { runtime, scanRoot } = fixture();
  const source = checkout(scanRoot, 'source', 'git@github.com:Team/Example.git');
  const projectId = bind(runtime, source);
  const target = checkout(scanRoot, 'target', 'git@github.com:Team/Example.git');

  const io = capturedIo();
  projectBindCommand(runtime, { projectId, project: target, json: true }, io);
  const binding = JSON.parse(io.logs.join('\n')) as { projectId: string; projectRoot: string };
  assert.equal(binding.projectId, projectId);

  const unknown = capturedIo();
  const unknownTarget = checkout(scanRoot, 'unknown-target');
  assert.throws(
    () =>
      projectBindCommand(
        runtime,
        { projectId: 'prj_00000000-0000-4000-8000-000000000000', project: unknownTarget },
        unknown,
      ),
    /unknown project/i,
  );

  const invalidRuntime = harnessRuntime(scanRoot, { hostAdapter: 'invalid-identity' });
  assert.throws(
    () => projectBindCommand(invalidRuntime, { projectId, project: target }, capturedIo()),
    /write commands are disabled/i,
  );
});

test('reconcile plans already-bound, bind and unbound checkouts deterministically', () => {
  const { runtime, scanRoot } = fixture();
  const bound = checkout(scanRoot, 'aaa-bound', 'git@github.com:Team/Example.git');
  const projectId = bind(runtime, bound);
  const bindable = checkout(scanRoot, 'bbb-bindable', 'https://github.com/Team/Example.git');
  const unbound = checkout(scanRoot, 'ccc-unbound');

  const proposal = planProjectReconcile(runtime, [scanRoot]);
  assert.equal(proposal.schemaVersion, 1);
  assert.match(proposal.proposalId, /^sha256:[a-f0-9]{64}$/);
  assert.deepEqual(proposal.roots, [scanRoot]);
  const byRoot = new Map(proposal.actions.map((action) => [action.projectRoot, action]));
  assert.equal(byRoot.get(bound)?.action, 'already-bound');
  assert.equal(byRoot.get(bindable)?.action, 'bind');
  assert.equal(byRoot.get(bindable)?.projectId, projectId);
  assert.equal(byRoot.get(unbound)?.action, 'unbound');

  // The proposal id is stable for the same state and changes with the state.
  assert.equal(planProjectReconcile(runtime, [scanRoot]).proposalId, proposal.proposalId);
  execFileSync('git', [
    '-C',
    unbound,
    'remote',
    'add',
    'origin',
    'git@github.com:Team/Example.git',
  ]);
  assert.notEqual(planProjectReconcile(runtime, [scanRoot]).proposalId, proposal.proposalId);

  const io = capturedIo();
  projectReconcileCommand(runtime, { roots: [scanRoot], json: true }, io);
  const printed = JSON.parse(io.logs.join('\n')) as { proposalId: string };
  assert.equal(printed.proposalId, planProjectReconcile(runtime, [scanRoot]).proposalId);

  assert.throws(
    () => planProjectReconcile(runtime, [join(scanRoot, 'missing')]),
    /not a directory/,
  );
});

test('reconcile apply binds pending checkouts and rejects stale or partial proposals', () => {
  const { runtime, scanRoot } = fixture();
  const source = checkout(scanRoot, 'source', 'git@github.com:Team/Example.git');
  const projectId = bind(runtime, source);
  checkout(scanRoot, 'target', 'git@github.com:Team/Example.git');

  assert.throws(
    () => projectReconcileCommand(runtime, { roots: [scanRoot], yes: true }, capturedIo()),
    /requires both --proposal/,
  );
  assert.throws(
    () =>
      projectReconcileCommand(
        runtime,
        { roots: [scanRoot], proposal: 'sha256:stale' },
        capturedIo(),
      ),
    /requires both --proposal/,
  );
  assert.throws(
    () => applyProjectReconcile(runtime, [scanRoot], 'sha256:stale'),
    /stale or changed/,
  );

  const proposal = planProjectReconcile(runtime, [scanRoot]);
  const io = capturedIo();
  projectReconcileCommand(
    runtime,
    { roots: [scanRoot], proposal: proposal.proposalId, yes: true, json: true },
    io,
  );
  const result = JSON.parse(io.logs.join('\n')) as {
    applied: Array<{ projectId: string }>;
    skipped: Array<{ action: string }>;
  };
  assert.equal(result.applied.length, 1);
  assert.equal(result.applied[0]?.projectId, projectId);
  assert.ok(result.skipped.some((action) => action.action === 'already-bound'));

  // Applying again is a no-op: every checkout is already bound.
  const again = applyProjectReconcile(
    runtime,
    [scanRoot],
    planProjectReconcile(runtime, [scanRoot]).proposalId,
  );
  assert.deepEqual(again.applied, []);

  const invalidRuntime = harnessRuntime(scanRoot, { hostAdapter: 'invalid-identity' });
  assert.throws(
    () =>
      projectReconcileCommand(
        invalidRuntime,
        { roots: [scanRoot], proposal: proposal.proposalId, yes: true },
        capturedIo(),
      ),
    /write commands are disabled/i,
  );
});

test('reconcile reports ambiguous aliases and conflicts without guessing', () => {
  const { runtime, scanRoot } = fixture();
  const ambiguous = checkout(scanRoot, 'ambiguous', 'git@github.com:Team/Shared.git');
  const now = '2026-11-29T00:00:00.000Z';
  writeRegistryRecords(runtime.stateRoot, [
    {
      path: identityPath(runtime.stateRoot, 'prj_11111111-1111-4111-8111-111111111111'),
      value: {
        schemaVersion: 1,
        projectId: 'prj_11111111-1111-4111-8111-111111111111',
        displayName: 'First',
        remoteAliases: ['github.com/team/shared'],
        createdAt: now,
        updatedAt: now,
      },
    },
    {
      path: identityPath(runtime.stateRoot, 'prj_22222222-2222-4222-8222-222222222222'),
      value: {
        schemaVersion: 1,
        projectId: 'prj_22222222-2222-4222-8222-222222222222',
        displayName: 'Second',
        remoteAliases: ['github.com/team/shared'],
        createdAt: now,
        updatedAt: now,
      },
    },
  ]);
  const conflicted = checkout(scanRoot, 'conflicted');
  mkdirSync(join(bindingPath(runtime.stateRoot, conflicted), '..'), { recursive: true });
  writeFileSync(bindingPath(runtime.stateRoot, conflicted), '{"schemaVersion":1}\n');

  const proposal = planProjectReconcile(runtime, [scanRoot]);
  const byRoot = new Map(proposal.actions.map((action) => [action.projectRoot, action]));
  assert.equal(byRoot.get(ambiguous)?.action, 'ambiguous');
  assert.equal(byRoot.get(ambiguous)?.reasonCode, 'multiple-project-candidates');
  assert.equal(byRoot.get(conflicted)?.action, 'conflict');
  assert.match(byRoot.get(conflicted)?.reasonCode ?? '', /Invalid project binding/);

  // Apply skips both non-bind actions instead of guessing.
  const result = applyProjectReconcile(runtime, [scanRoot], proposal.proposalId);
  assert.deepEqual(result.applied, []);
  assert.equal(result.skipped.length, 2);
});

test('reconcile apply surfaces partial failures instead of claiming success', () => {
  const { runtime, scanRoot } = fixture();
  const source = checkout(scanRoot, 'source', 'git@github.com:Team/Example.git');
  bind(runtime, source);
  const target = checkout(scanRoot, 'target', 'git@github.com:Team/Example.git');
  const proposal = planProjectReconcile(runtime, [scanRoot]);
  assert.ok(proposal.actions.some((action) => action.action === 'bind'));

  // Occupy the target projection path after planning: apply must fail closed
  // per checkout instead of claiming a successful bind.
  writeFileSync(join(target, '.agent-docs'), 'occupied\n');
  assert.throws(
    () => applyProjectReconcile(runtime, [scanRoot], proposal.proposalId),
    /partially applied \(0 bound\)/,
  );
});

test('reconcile discovers checkouts through git metadata and agent-docs markers', () => {
  const { runtime, scanRoot } = fixture();
  const marker = join(scanRoot, 'marker-project');
  mkdirSync(join(marker, '.agent-docs'), { recursive: true });
  writeFileSync(join(marker, '.agent-docs', 'README.md'), '# Memory\n');
  const nested = join(scanRoot, 'nested');
  const gitProject = checkout(nested, 'git-project');
  const proposal = planProjectReconcile(runtime, [scanRoot]);
  const roots = proposal.actions.map((action) => action.projectRoot);
  assert.ok(roots.includes(marker));
  assert.ok(roots.includes(gitProject));
  assert.ok(proposal.actions.every((action) => action.action === 'unbound'));
});
