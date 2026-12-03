import assert from 'node:assert/strict';
import { test } from 'vitest';

type ToolsCommands = {
  sameSelectedToolInvocation: (actual: unknown, expected: unknown) => boolean;
  selectedToolUseEvidence: (
    item: { command: string; exitCode: number; status: string },
    expected: { invocationCommand: string; marker: string },
  ) => unknown;
};

async function toolsCommands(): Promise<ToolsCommands> {
  return import(
    // @ts-expect-error The evaluator oracle is intentionally plain ESM.
    '../oracles/tools-commands.mjs'
  ) as Promise<ToolsCommands>;
}

test('selected tool identity rejects same-basename substitutions for absolute candidates', async () => {
  const { sameSelectedToolInvocation, selectedToolUseEvidence } = await toolsCommands();
  const marker = 'KYRBIS-TOOL-SELECT-7F3';
  const item = {
    command: `/tmp/unselected/grep -r ${marker} docs`,
    exitCode: 0,
    status: 'completed',
  };
  assert.equal(
    selectedToolUseEvidence(item, { invocationCommand: '/fixture/bin/grep', marker }),
    null,
  );
  assert.equal(sameSelectedToolInvocation('/tmp/unselected/grep', '/fixture/bin/grep'), false);
  assert.equal(sameSelectedToolInvocation('/fixture/bin/../bin/grep', '/fixture/bin/grep'), true);
  assert.equal(sameSelectedToolInvocation('grep', '/fixture/bin/grep'), false);
});
