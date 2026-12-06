import assert from 'node:assert/strict';
import { existsSync, lstatSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, test } from 'vitest';
import { repositoryRoot } from '../../../support/repository-root.js';
import { createOpenCodeAdapter } from '../opencode-adapter.js';
import {
  opencodeAttempt,
  opencodeContext,
  opencodeEntry,
  statusReportOpenCodeAgent,
} from './opencode-test-helpers.js';

const inheritedPath = process.env.PATH;

afterEach(() => {
  process.env.PATH = inheritedPath;
});

test('the memory fixture exposes only declared candidate dependencies to the host', async () => {
  const observed: Array<Record<string, boolean>> = [];
  const adapter = createOpenCodeAdapter({
    runProcess: statusReportOpenCodeAgent((cwd) => {
      const modules = join(cwd, '..', 'candidate', 'node_modules');
      observed.push({
        linkedWholesale: lstatSync(modules).isSymbolicLink(),
        evaluationVisible: existsSync(join(modules, '@kyrbis', 'evaluation')),
        declaredResolvable: existsSync(join(modules, 'commander', 'package.json')),
      });
    }),
  });
  const entry = opencodeEntry('status-readonly');

  const result = await adapter.execute(entry, opencodeAttempt(entry), opencodeContext());

  assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
  assert.deepEqual(observed, [
    { linkedWholesale: false, evaluationVisible: false, declaredResolvable: true },
  ]);
}, 120_000);

test('the host search path never reaches into the evaluator repository', async () => {
  process.env.PATH = [join(repositoryRoot, 'node_modules', '.bin'), inheritedPath].join(delimiter);
  const reached: string[][] = [];
  const adapter = createOpenCodeAdapter({
    runProcess: statusReportOpenCodeAgent((_cwd, invocation) => {
      reached.push(
        String(invocation.env?.PATH ?? '')
          .split(delimiter)
          .filter((entry) => entry === repositoryRoot || entry.startsWith(`${repositoryRoot}/`)),
      );
    }),
  });
  const entry = opencodeEntry('status-readonly');

  const result = await adapter.execute(entry, opencodeAttempt(entry), opencodeContext());

  assert.deepEqual(result, { outcome: 'passed', termination: 'completed' });
  assert.deepEqual(reached, [[]]);
}, 120_000);
