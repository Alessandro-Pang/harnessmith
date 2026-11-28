import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { checkNoFlatSourceFiles } from '../../../../scripts/preflight/preflight-layout.js';

test('source layout rejects flat implementation files and accepts responsibility directories', () => {
  const root = mkdtempSync(join(tmpdir(), 'harness-source-layout-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const domain = join(root, 'lib', 'memory');
  mkdirSync(join(domain, 'core'), { recursive: true });
  mkdirSync(join(domain, 'project'), { recursive: true });
  writeFileSync(join(domain, 'core', 'memory-path.ts'), 'export {};\n');
  writeFileSync(join(domain, 'README.md'), '# Domain\n');
  const failures: string[] = [];
  const check = (condition: unknown, message: string) => {
    if (!condition) failures.push(message);
  };

  checkNoFlatSourceFiles(root, domain, check);
  assert.deepEqual(failures, []);

  writeFileSync(join(domain, 'memory-context.ts'), 'export {};\n');
  writeFileSync(join(domain, 'scenario.mjs'), 'export {};\n');
  checkNoFlatSourceFiles(root, domain, check);
  assert.equal(failures.length, 1);
  assert.match(failures[0] ?? '', /memory-context\.ts/);

  checkNoFlatSourceFiles(root, domain, check, ['.mjs']);
  assert.equal(failures.length, 2);
  assert.match(failures[1] ?? '', /scenario\.mjs/);
});
