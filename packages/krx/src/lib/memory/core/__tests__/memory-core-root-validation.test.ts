import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';
import { capturedIo } from '../../../../__tests__/helpers/harness.js';
import {
  baseMetadata,
  doc,
  temporaryRoot,
} from '../../../../__tests__/helpers/memory-document-fixtures.js';
import { taskValidationHooks } from '../../../task/task-validation-hooks.js';
import { generatedHandoffSessionId } from '../../handoff/handoff-identity.js';
import { inputContentDigest } from '../../input/memory-input.js';
import { validateMemoryRoot } from '../memory-validation.js';
import { validateAutopilotDocumentRules } from '../rules/memory-autopilot-document-rules.js';

const projectCoreBody = [
  '## Active Work',
  '',
  '- <活跃工作创建后补充 memory 引用>',
  '',
  '## Important Inputs',
  '',
  '- <重要输入创建后补充 memory 引用>',
  '',
  '## Distilled Memory',
  '',
  '- <提炼记忆创建后补充 memory 引用>',
  '',
  '## Recent Handoffs',
  '',
  '- <最近交接创建后补充 memory 引用>',
  '',
].join('\n');

function coreMetadata(): Map<string, unknown> {
  return new Map<string, unknown>([
    ['type', 'agent-memory-index'],
    ['memory-kind', 'index'],
    ['status', 'active'],
  ]);
}

test('core.md enforces the managed section layout for each root kind', () => {
  const root = temporaryRoot();
  const corePath = join(root, 'core.md');
  const io = capturedIo();
  assert.equal(
    validateAutopilotDocumentRules(
      root,
      corePath,
      projectCoreBody,
      projectCoreBody,
      coreMetadata(),
      'project',
      io,
    ),
    0,
  );
  assert.deepEqual(io.errors, []);

  const globalBody = '## User Profile\n\n- <画像创建后补充 memory 引用>\n';
  const globalIo = capturedIo();
  assert.equal(
    validateAutopilotDocumentRules(
      root,
      corePath,
      globalBody,
      globalBody,
      coreMetadata(),
      'global',
      globalIo,
    ),
    0,
  );

  const taskBody = [
    '## Active Work',
    '',
    '- <当前任务>',
    '',
    '## Blocked / Waiting',
    '',
    '- <阻塞项>',
    '',
    '## Recent Checkpoints',
    '',
    '- <检查点>',
    '',
    '## Recovery Handoffs',
    '',
    '- <交接>',
    '',
  ].join('\n');
  const taskIo = capturedIo();
  assert.equal(
    validateAutopilotDocumentRules(
      root,
      corePath,
      taskBody,
      taskBody,
      coreMetadata(),
      'task',
      taskIo,
    ),
    0,
  );

  const autoIo = capturedIo();
  assert.equal(
    validateAutopilotDocumentRules(
      root,
      corePath,
      projectCoreBody,
      projectCoreBody,
      coreMetadata(),
      'auto',
      autoIo,
    ),
    0,
  );

  const wrongShape = capturedIo();
  const globalInProject = `${projectCoreBody}\n## User Profile\n\n- <画像创建后补充 memory 引用>\n`;
  assert.ok(
    validateAutopilotDocumentRules(
      root,
      corePath,
      globalInProject,
      globalInProject,
      coreMetadata(),
      'project',
      wrongShape,
    ) > 0,
  );
  assert.match(wrongShape.errors.join('\n'), /does not match the project managed section layout/);

  const duplicateSection = capturedIo();
  const doubled = `${projectCoreBody}\n## Active Work\n\n- <重复创建后补充 memory 引用>\n`;
  assert.ok(
    validateAutopilotDocumentRules(
      root,
      corePath,
      doubled,
      doubled,
      coreMetadata(),
      'project',
      duplicateSection,
    ) > 0,
  );
  assert.match(duplicateSection.errors.join('\n'), /must appear exactly once/);

  const nonCanonical = capturedIo();
  const spaced = projectCoreBody.replace('## Active Work', '##  Active Work');
  assert.ok(
    validateAutopilotDocumentRules(
      root,
      corePath,
      spaced,
      spaced,
      coreMetadata(),
      'project',
      nonCanonical,
    ) > 0,
  );
  assert.match(nonCanonical.errors.join('\n'), /canonical heading/);
});

test('core entries keep one bounded pointer and the core stays inside its hard budget', () => {
  const root = temporaryRoot();
  const corePath = join(root, 'core.md');
  const withEntries = projectCoreBody.replace(
    '- <活跃工作创建后补充 memory 引用>',
    '- active note；memory:working/alpha.md',
  );
  const io = capturedIo();
  assert.equal(
    validateAutopilotDocumentRules(
      root,
      corePath,
      withEntries,
      withEntries,
      coreMetadata(),
      'project',
      io,
    ),
    0,
  );

  const twoPointers = capturedIo();
  const doubled = withEntries.replace(
    '- active note；memory:working/alpha.md',
    '- active note；memory:working/alpha.md memory:working/beta.md',
  );
  assert.ok(
    validateAutopilotDocumentRules(
      root,
      corePath,
      doubled,
      doubled,
      coreMetadata(),
      'project',
      twoPointers,
    ) > 0,
  );
  assert.match(twoPointers.errors.join('\n'), /exactly one canonical pointer/);

  const oversized = capturedIo();
  const longEntry = withEntries.replace(
    '- active note；memory:working/alpha.md',
    `- ${'x'.repeat(520)}；memory:working/alpha.md`,
  );
  assert.ok(
    validateAutopilotDocumentRules(
      root,
      corePath,
      longEntry,
      longEntry,
      coreMetadata(),
      'project',
      oversized,
    ) > 0,
  );
  assert.match(oversized.errors.join('\n'), /entry exceeds its byte limit/);

  const duplicatePointer = capturedIo();
  const duplicated = withEntries.replace(
    '- <提炼记忆创建后补充 memory 引用>',
    '- duplicate；memory:working/alpha.md',
  );
  assert.ok(
    validateAutopilotDocumentRules(
      root,
      corePath,
      duplicated,
      duplicated,
      coreMetadata(),
      'project',
      duplicatePointer,
    ) > 0,
  );
  assert.match(duplicatePointer.errors.join('\n'), /duplicate pointer/);

  const hardBudget = capturedIo();
  const padded = `${projectCoreBody}${'- filler line\n'.repeat(250)}`;
  assert.ok(
    validateAutopilotDocumentRules(
      root,
      corePath,
      padded,
      padded,
      coreMetadata(),
      'project',
      hardBudget,
    ) > 0,
  );
  assert.match(hardBudget.errors.join('\n'), /hard context budget/);

  const softBudget = capturedIo();
  const soft = `${projectCoreBody}${'- filler line\n'.repeat(160)}`;
  validateAutopilotDocumentRules(root, corePath, soft, soft, coreMetadata(), 'project', softBudget);
  assert.match(softBudget.errors.join('\n'), /WARNING Memory core exceeds its soft context budget/);
});

function inputDocument(content: string): string {
  const body = `\n# 原始输入\n\n${content}`;
  const metadata = new Map<string, unknown>([
    ['title', 'Captured constraint'],
    ['description', 'Captured constraint description'],
    ['type', 'user-input'],
    ['memory-kind', 'input'],
    ['status', 'active'],
    ['owners', ['test-owner']],
    ['created', '2026-11-29'],
    ['updated', '2026-11-29'],
    ['project', 'project'],
    ['tags', ['autopilot']],
    ['scope', []],
    ['source-refs', []],
    ['source-of-truth', false],
    ['schema-version', 1],
    ['input-source', 'chat'],
    ['verbatim', true],
    ['input-schema-version', 2],
    ['input-purpose', 'constraint'],
    ['retention', 'durable'],
    ['content-digest', `sha256:${inputContentDigest(content, 'chat', true)}`],
    ['document-purpose', 'Captured constraint'],
    ['document-purpose-schema-version', 1],
  ]);
  return doc(metadata, body);
}

function handoffDocument(sessionBase: string, generation: number, status: string): string {
  const sessionId = generatedHandoffSessionId(sessionBase, generation);
  const metadata = new Map<string, unknown>([
    ['title', `Handoff ${sessionId}`],
    ['description', `Handoff ${sessionId} recovery snapshot`],
    ['type', 'session-handoff'],
    ['memory-kind', 'episode'],
    ['status', status],
    ['owners', ['test-owner']],
    ['created', '2026-11-29'],
    ['updated', '2026-11-29'],
    ['project', 'project'],
    ['tags', ['handoff']],
    ['scope', []],
    ['source-refs', []],
    ['source-of-truth', false],
    ['schema-version', 1],
    ['snapshot-mode', 'replace'],
    ['session-id', sessionId],
    ['session-base', sessionBase],
    ['handoff-generation', generation],
    ['session-queryable', false],
    ['checkpoint-reason', 'compaction'],
    ['fact-class', 'recovery-state'],
    ['expiry-policy', 'handoff-lifecycle'],
    ['document-purpose', `Handoff ${sessionId}`],
    ['document-purpose-schema-version', 1],
  ]);
  const body = [
    '# 当前目标',
    '',
    'Continue.',
    '',
    '# 已完成',
    '',
    'Step one.',
    '',
    '# 下一步',
    '',
    'Step two.',
    '',
  ].join('\n');
  return doc(metadata, body);
}

function write(root: string, relativePath: string, content: string): string {
  const path = join(root, relativePath);
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
  return path;
}

test('root validation passes a clean root and reports cross-document identity collisions', () => {
  const root = temporaryRoot();
  write(root, 'distilled/note.md', doc(baseMetadata(), 'A note.\n'));
  const io = capturedIo();
  validateMemoryRoot(root, io, { rootKind: 'task', taskHooks: taskValidationHooks });
  assert.match(io.logs.join('\n'), /Memory check passed/);

  const duplicateSession = temporaryRoot();
  write(duplicateSession, 'distilled/a.md', doc(baseMetadata({ 'session-id': 'ses-dup' }), 'A.\n'));
  write(duplicateSession, 'distilled/b.md', doc(baseMetadata({ 'session-id': 'ses-dup' }), 'B.\n'));
  const sessionIo = capturedIo();
  assert.throws(
    () =>
      validateMemoryRoot(duplicateSession, sessionIo, {
        rootKind: 'task',
        quietSuccess: true,
        taskHooks: taskValidationHooks,
      }),
    /Memory check failed/,
  );
  assert.match(sessionIo.errors.join('\n'), /Duplicate session-id identity/);

  const duplicateInput = temporaryRoot();
  const content = '同一条原始输入。\n';
  write(duplicateInput, 'inputs/a.md', inputDocument(content));
  write(duplicateInput, 'inputs/b.md', inputDocument(content));
  const inputIo = capturedIo();
  assert.throws(
    () =>
      validateMemoryRoot(duplicateInput, inputIo, {
        rootKind: 'task',
        quietSuccess: true,
        taskHooks: taskValidationHooks,
      }),
    /Memory check failed/,
  );
  assert.match(inputIo.errors.join('\n'), /Duplicate input identity/);
});

test('root validation enforces handoff generation lifecycle across files', () => {
  const root = temporaryRoot();
  write(root, 'sessions/2026/11/29/base.md', handoffDocument('base', 1, 'complete'));
  write(root, 'sessions/2026/11/29/base--g2.md', handoffDocument('base', 2, 'active'));
  const io = capturedIo();
  validateMemoryRoot(root, io, {
    rootKind: 'task',
    quietSuccess: true,
    taskHooks: taskValidationHooks,
  });
  assert.deepEqual(io.errors, []);

  const stale = temporaryRoot();
  write(stale, 'sessions/2026/11/29/base.md', handoffDocument('base', 1, 'active'));
  write(stale, 'sessions/2026/11/29/base--g2.md', handoffDocument('base', 2, 'active'));
  const staleIo = capturedIo();
  assert.throws(
    () =>
      validateMemoryRoot(stale, staleIo, {
        rootKind: 'task',
        quietSuccess: true,
        taskHooks: taskValidationHooks,
      }),
    /Memory check failed/,
  );
  assert.match(staleIo.errors.join('\n'), /Multiple active handoff generations/);
});

test('root validation fails closed on secrets, budgets, symlinks and broken references', () => {
  const secret = temporaryRoot();
  write(
    secret,
    'distilled/leak.md',
    doc(baseMetadata(), 'credential AKIAIOSFODNN7EXAMPLE must never persist.\n'),
  );
  const secretIo = capturedIo();
  assert.throws(
    () => validateMemoryRoot(secret, secretIo, { rootKind: 'project', quietSuccess: true }),
    /Memory check failed/,
  );
  assert.match(secretIo.errors.join('\n'), /high-confidence secret material/);
  assert.ok(!secretIo.errors.join('\n').includes('AKIAIOSFODNN7EXAMPLE'));

  const budget = temporaryRoot();
  const path = write(budget, 'distilled/note.md', doc(baseMetadata(), 'small\n'));
  const budgetIo = capturedIo();
  assert.throws(
    () =>
      validateMemoryRoot(budget, budgetIo, {
        rootKind: 'project',
        quietSuccess: true,
        contentOverrides: new Map([[path, 'x'.repeat(2 * 1024 * 1024 + 1)]]),
      }),
    /Memory check failed/,
  );
  assert.match(budgetIo.errors.join('\n'), /byte budget exceeded/);

  const broken = temporaryRoot();
  write(
    broken,
    'distilled/note.md',
    doc(baseMetadata(), 'See memory:distilled/missing for context.\n'),
  );
  const brokenIo = capturedIo();
  assert.throws(
    () =>
      validateMemoryRoot(broken, brokenIo, {
        rootKind: 'task',
        quietSuccess: true,
        taskHooks: taskValidationHooks,
      }),
    /Memory check failed/,
  );
  assert.match(brokenIo.errors.join('\n'), /Broken memory reference: memory:distilled\/missing/);

  const invalidFrontmatter = temporaryRoot();
  write(invalidFrontmatter, 'distilled/bad.md', '---\nvalue: [\n---\nbody\n');
  const frontmatterIo = capturedIo();
  assert.throws(
    () =>
      validateMemoryRoot(invalidFrontmatter, frontmatterIo, {
        rootKind: 'project',
        quietSuccess: true,
      }),
    /Memory check failed/,
  );
  assert.match(frontmatterIo.errors.join('\n'), /Invalid memory frontmatter/);

  const missing = temporaryRoot();
  const missingIo = capturedIo();
  assert.throws(
    () => validateMemoryRoot(join(missing, 'absent'), missingIo, { quietSuccess: true }),
    /Memory check failed: 1 issue/,
  );
  assert.match(missingIo.errors.join('\n'), /Invalid managed memory tree/);
});

test.skipIf(process.platform === 'win32')(
  'root validation rejects symbolic links in the managed tree',
  () => {
    const root = temporaryRoot();
    write(root, 'distilled/note.md', doc(baseMetadata(), 'A note.\n'));
    symlinkSync(join(root, 'distilled', 'note.md'), join(root, 'distilled', 'alias.md'));
    const io = capturedIo();
    assert.throws(
      () => validateMemoryRoot(root, io, { rootKind: 'project', quietSuccess: true }),
      /Memory check failed: 1 issue/,
    );
    assert.match(io.errors.join('\n'), /Invalid memory reference or managed memory entry/);
  },
);
