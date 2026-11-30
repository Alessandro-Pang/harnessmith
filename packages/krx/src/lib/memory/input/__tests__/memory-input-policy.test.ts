import assert from 'node:assert/strict';
import { test } from 'vitest';
import { resolveInputPolicy } from '../memory-input-policy.js';

test('input policy applies the documented defaults when optional fields are omitted', () => {
  assert.deepEqual(
    resolveInputPolicy({ title: 'Default input', source: 'chat', content: 'Body' }),
    { mode: 'verbatim', purpose: 'explicit-retain', retention: 'durable' },
  );
});
