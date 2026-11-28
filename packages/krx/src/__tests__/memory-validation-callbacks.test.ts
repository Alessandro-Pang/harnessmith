import assert from 'node:assert/strict';
import { beforeEach, test, vi } from 'vitest';
import { validateMemoryPreflight } from '../lib/memory/core/memory-preflight.js';

const validationControl = vi.hoisted(() => ({
  rootLog: '',
  rootDiagnostic: undefined as string | undefined,
}));

vi.mock('../lib/memory/core/memory-validation.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../lib/memory/core/memory-validation.js')>();
  return {
    ...original,
    validateMemoryRoot: (...args: Parameters<typeof original.validateMemoryRoot>) => {
      if (validationControl.rootLog) args[1].log(validationControl.rootLog);
      if (validationControl.rootDiagnostic) {
        args[1].error('Display wording may change', {
          memoryDiagnosticCode: validationControl.rootDiagnostic,
        });
        throw new Error('Memory check failed');
      }
    },
  };
});

beforeEach(() => {
  validationControl.rootLog = '';
  validationControl.rootDiagnostic = undefined;
});

test('memory preflight ignores informational validator output', () => {
  validationControl.rootLog = 'Memory check passed';

  assert.doesNotThrow(() => validateMemoryPreflight('/virtual-memory-root', 'project'));
});

test('memory preflight classifies repairable failures by diagnostic code, not display text', () => {
  validationControl.rootDiagnostic = 'input-identity';

  assert.doesNotThrow(() =>
    validateMemoryPreflight('/virtual-memory-root', 'project', {
      allowInputIdentityDiagnostics: true,
    }),
  );
});
