import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { checkEvaluationPackageBoundary } from '../preflight-evaluation-boundary.js';

function fixture(): { root: string; errors: string[] } {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-eval-boundary-'));
  const errors: string[] = [];
  for (const directory of ['evaluation', 'cli/src', 'krx/src', 'shared/src']) {
    mkdirSync(join(root, 'packages', directory), { recursive: true });
  }
  for (const product of ['cli', 'krx', 'shared']) {
    writeFileSync(join(root, 'packages', product, 'package.json'), '{}');
  }
  writeFileSync(
    join(root, 'packages/evaluation/package.json'),
    JSON.stringify({ name: '@kyrbis/evaluation', private: true }),
  );
  writeFileSync(join(root, 'package.json'), JSON.stringify({ files: ['bin', 'dist'] }));
  return { root, errors };
}

test('evaluation boundary accepts a private one-way maintenance package', () => {
  const { root, errors } = fixture();
  try {
    checkEvaluationPackageBoundary(root, (condition, message) => {
      if (!condition) errors.push(message);
    });
    assert.deepEqual(errors, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('evaluation boundary rejects relative imports and broad package roots', () => {
  const { root, errors } = fixture();
  try {
    writeFileSync(
      join(root, 'packages/krx/src/cli.ts'),
      "import '../../evaluation/src/records/eval-gate.js';\n",
    );
    const broadRoots = ['packages', './packages/evaluation/'];
    writeFileSync(join(root, 'package.json'), JSON.stringify({ files: broadRoots }));
    checkEvaluationPackageBoundary(root, (condition, message) => {
      if (!condition) errors.push(message);
    });
    assert.ok(errors.some((message) => message.includes('eval-gate.js')));
    for (const path of broadRoots) {
      assert.ok(
        errors.some(
          (message) => message.includes('must not publish evaluation') && message.endsWith(path),
        ),
        `${path} must be rejected: ${errors.join('; ')}`,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('evaluation boundary rejects published catalogs and schemas, not only sources', () => {
  const { root, errors } = fixture();
  const published = [
    'packages/evaluation/catalog/behavior/scenarios.v1.json',
    'packages/evaluation/schemas/run.schema.json',
  ];
  try {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ files: ['bin', ...published] }));
    checkEvaluationPackageBoundary(root, (condition, message) => {
      if (!condition) errors.push(message);
    });
    for (const path of published) {
      assert.ok(
        errors.some(
          (message) => message.includes('must not publish evaluation') && message.endsWith(path),
        ),
        `${path} must be rejected: ${errors.join('; ')}`,
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('evaluation boundary rejects production dependencies and published source', () => {
  const { root, errors } = fixture();
  try {
    writeFileSync(
      join(root, 'packages/krx/src/cli.ts'),
      "import '@kyrbis/evaluation/records/eval-gate';\n",
    );
    writeFileSync(
      join(root, 'packages/krx/package.json'),
      JSON.stringify({ peerDependencies: { '@kyrbis/evaluation': 'workspace:*' } }),
    );
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ files: ['packages/evaluation/src'] }),
    );
    checkEvaluationPackageBoundary(root, (condition, message) => {
      if (!condition) errors.push(message);
    });
    assert.ok(errors.some((message) => message.includes('must not depend')));
    assert.ok(errors.some((message) => message.includes('must not publish')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
