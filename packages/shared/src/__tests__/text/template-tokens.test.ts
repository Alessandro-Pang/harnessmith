import assert from 'node:assert/strict';
import { replaceTemplateTokens } from '@harnessmith/shared/text/template-tokens';
import { test } from 'vitest';

test('template token replacement preserves unknown and inherited names', () => {
  const values = Object.create({ INHERITED: 'not-available' }) as Record<string, string>;
  values.KNOWN = 'value';

  assert.equal(
    replaceTemplateTokens('{{KNOWN}} {{UNKNOWN}} {{INHERITED}}', values),
    'value {{UNKNOWN}} {{INHERITED}}',
  );
});
