import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  defaultAgentNames,
  supportedAgentNames,
} from '../../../packages/cli/src/adapters/adapter-registry.js';
import { checkAdapterSet } from '../preflight-adapters.js';

test('Adapter preflight accepts the default registry order as its complete target set', () => {
  const observations: Array<{ condition: boolean; message: string }> = [];

  checkAdapterSet([...defaultAgentNames], 'test preflight', (condition, message) => {
    observations.push({ condition: Boolean(condition), message });
  });

  assert.deepEqual(observations, [
    {
      condition: true,
      message: `test preflight did not cover every default adapter: ${defaultAgentNames.join(', ')}`,
    },
  ]);
});

test('Adapter preflight reports the observed target set when one default entry is missing', () => {
  const incomplete = defaultAgentNames.slice(0, -1);
  const observations: Array<{ condition: boolean; message: string }> = [];

  checkAdapterSet([...incomplete], 'test preflight', (condition, message) => {
    observations.push({ condition: Boolean(condition), message });
  });

  assert.deepEqual(observations, [
    {
      condition: false,
      message: `test preflight did not cover every default adapter: ${incomplete.join(', ')}`,
    },
  ]);
});

test('Adapter preflight rejects special adapters mixed into the default target set', () => {
  const observations: Array<{ condition: boolean; message: string }> = [];

  checkAdapterSet([...supportedAgentNames], 'test preflight', (condition, message) => {
    observations.push({ condition: Boolean(condition), message });
  });

  assert.equal(observations[0]?.condition, false);
});
