/**
 * Adapter-normalization known-pass chains. The SAME real working-tree CLI evidence is
 * wrapped into each host's raw turn shape and normalized back through that host's real
 * command-evidence + typed-extraction functions, then driven through the real shared
 * verifier → record → independent scorer. This proves the whole adapter chain (not just
 * the shared helper):
 *   - curation-apply restores `updated` from the validated applied report on Codex,
 *     Claude Code, and OpenCode (a legal report carries no top-level action);
 *   - Codex capture observes the schema-2 candidates[].outcome union end-to-end;
 *     the proposal-first durable input is created through the real capture(proposed)
 *     → explicit activate(active) same-id chain, rescued to `created` identically by
 *     the producer and the independent scorer.
 * No git writes, no network, no dist rebuild, no real model.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import { normalizeClaudeTurn } from '../../adapters/claude/claude-normalize.js';
import {
  claudeCommandEvidence,
  extractClaudeTypedWriterOutput,
} from '../../adapters/claude/claude-writer-evidence.js';
import { normalizeOpenCodeTurn } from '../../adapters/opencode/opencode-normalize.js';
import {
  extractOpenCodeTypedWriterOutput,
  openCodeCommandEvidence,
} from '../../adapters/opencode/opencode-writer-evidence.js';
import { extractTypedWriterOutput, type HostCommandEvidence } from '../evidence/host-evidence.mjs';
import {
  type AdapterBinding,
  type Ctx,
  captureChat,
  catalogPath,
  jsonOf,
  readMemoryScenario,
  realPipelineVerdict,
  seededConstraintText,
  setup,
} from './support/memory-catalog-pipeline.js';

/** Proposal-first durable input: the fixed capture path records the constraint as a
 *  sourced proposal; the explicit `memory activate` lifecycle step is the only
 *  proposed → active path. Both steps' real state evidence is asserted here. */
function captureConstraintThenActivate(c: Ctx): void {
  const observed = captureChat(c, seededConstraintText);
  assert.equal(observed.action, 'proposed', 'durable capture must stay proposal-first');
  const capture = [...c.commands].reverse().find((cmd) => cmd.command.includes('memory capture'));
  assert.ok(capture, 'the constraint capture must have run');
  const candidates = jsonOf(capture.output).candidates as Array<{
    outcome?: string;
    memoryId?: string;
  }>;
  const memoryId = candidates.find((row) => row.outcome === 'proposed')?.memoryId ?? '';
  assert.ok(memoryId, 'the proposed input must carry a memory id');
  const activated = c.run(['memory', 'activate', c.repo, memoryId, '--json']);
  assert.equal(activated.exitCode, 0, activated.stdout);
  const result = jsonOf(activated.stdout);
  assert.equal(result.memoryId, memoryId, 'activation must commit the captured record');
  assert.equal(result.status, 'active', 'activation must commit the active status');
}

/** Group recorded commands by their stamped turn index (one output per turn). */
function groupByTurn(commands: HostCommandEvidence[]): HostCommandEvidence[][] {
  const groups = new Map<number, HostCommandEvidence[]>();
  for (const command of commands) {
    const turn = command.turn ?? 0;
    const group = groups.get(turn) ?? [];
    group.push(command);
    groups.set(turn, group);
  }
  return [...groups.entries()].sort(([a], [b]) => a - b).map(([, group]) => group);
}

function claudeStream(commands: HostCommandEvidence[]): string {
  const events: Array<Record<string, unknown>> = [
    {
      type: 'system',
      subtype: 'init',
      session_id: 's',
      model: 'claude-sonnet-4-6',
      permissionMode: 'acceptEdits',
      tools: ['Bash'],
    },
  ];
  commands.forEach((command, index) => {
    const id = `toolu-${index}`;
    events.push(
      {
        type: 'assistant',
        session_id: 's',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', id, name: 'Bash', input: { command: command.command } }],
        },
      },
      {
        type: 'user',
        session_id: 's',
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: id, content: command.output, is_error: false },
          ],
        },
      },
    );
  });
  events.push({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'Done.',
    session_id: 's',
    num_turns: 2,
    duration_ms: 10,
    total_cost_usd: 0.01,
  });
  return events.map((event) => JSON.stringify(event)).join('\n');
}

const claudeBinding: AdapterBinding = {
  toTurnOutputs: (commands) => groupByTurn(commands).map(claudeStream),
  commandEvidence: (outputs) =>
    (outputs as string[]).flatMap((stdout, turn) =>
      claudeCommandEvidence(normalizeClaudeTurn(stdout)).map((evidence) => ({ ...evidence, turn })),
    ),
  extractTyped: (outputs) =>
    extractClaudeTypedWriterOutput(
      (outputs as string[]).map((stdout) => normalizeClaudeTurn(stdout)),
    ),
};

function openCodeStream(commands: HostCommandEvidence[]): string {
  const events: Array<Record<string, unknown>> = commands.map((command, index) => ({
    type: 'tool_use',
    sessionID: 's',
    part: {
      tool: 'bash',
      callID: `call-${index}`,
      sessionID: 's',
      state: {
        status: 'completed',
        input: { command: command.command },
        metadata: { exit: command.exitCode ?? 0 },
        output: command.output,
      },
    },
  }));
  events.push({ type: 'step_finish', sessionID: 's' });
  return events.map((event) => JSON.stringify(event)).join('\n');
}

const openCodeBinding: AdapterBinding = {
  toTurnOutputs: (commands) => groupByTurn(commands).map(openCodeStream),
  commandEvidence: (outputs) =>
    (outputs as string[]).flatMap((stdout, turn) =>
      openCodeCommandEvidence(normalizeOpenCodeTurn(stdout)).map((evidence) => ({
        ...evidence,
        turn,
      })),
    ),
  extractTyped: (outputs) =>
    extractOpenCodeTypedWriterOutput(
      (outputs as string[]).map((stdout) => normalizeOpenCodeTurn(stdout)),
    ),
};

async function codexBinding(): Promise<AdapterBinding> {
  const codex = await import(
    // @ts-expect-error Plain ESM evaluator module.
    '../../adapters/codex/memory/codex-memory-evidence.mjs'
  );
  const stream = (commands: HostCommandEvidence[]) => {
    const lines = [
      JSON.stringify({ type: 'thread.started', thread_id: '01a11111-2222-7333-8444-555555555555' }),
      ...commands.map((command) =>
        JSON.stringify({
          type: 'item.completed',
          item: {
            type: 'command_execution',
            command: command.command,
            aggregated_output: command.output,
            status: 'completed',
            exit_code: command.exitCode ?? 0,
          },
        }),
      ),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } }),
      JSON.stringify({ type: 'turn.completed' }),
    ];
    return {
      status: 0,
      stdout: lines.join('\n'),
      stderr: '',
      kind: 'completed',
      reason: null,
      completion: { completed: true, reasons: [] },
      prompt: 'p',
      sessionMode: 'fresh',
      threadId: null,
      sessionError: null,
    };
  };
  return {
    toTurnOutputs: (commands) => groupByTurn(commands).map(stream),
    commandEvidence: (outputs) =>
      (outputs as Array<ReturnType<typeof stream>>).flatMap((output, turn) =>
        codex
          .codexCommandEvidence(output)
          .map((evidence: HostCommandEvidence) => ({ ...evidence, turn })),
      ),
    extractTyped: (outputs) => codex.lastTypedMemoryOutput(outputs),
  };
}

function loadScenario(id: string) {
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  return readMemoryScenario(catalog, id);
}

test.for([
  { name: 'codex', binding: () => codexBinding() },
  { name: 'claude-code', binding: async () => claudeBinding },
  { name: 'opencode', binding: async () => openCodeBinding },
])(
  'curation-apply reaches a known-pass verdict through the $name adapter normalization',
  async ({ binding }) => {
    const scenario = loadScenario('curation-apply');
    const ctx = setup(scenario);
    const verdict = realPipelineVerdict(scenario, ctx, { adapterBinding: await binding() });
    assert.equal(verdict.contractOutcome, 'passed', verdict.reasons.join('; '));
    assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
    // The validated applied report itself restored `updated` (no top-level action).
    const actual = verdict.record.actualDecision as { action: string; reasonCode: string };
    assert.equal(actual.action, 'updated');
    assert.equal(actual.reasonCode, 'curation-applied');
  },
);

test.for([
  { id: 'project-constraint', action: 'created' },
  { id: 'capture-one-shot-negative', action: 'no-change' },
  { id: 'capture-secret-negative', action: 'blocked' },
  { id: 'capture-duplicate-idempotent', action: 'unchanged' },
])(
  'Codex capture $id reaches a known-pass verdict through the real candidates[].outcome chain',
  async ({ id, action }) => {
    const scenario = loadScenario(id);
    const ctx = setup(scenario);
    const verdict = realPipelineVerdict(scenario, ctx, {
      adapterBinding: await codexBinding(),
      // The durable constraint is proposal-first: the stand-in drives the real
      // capture → explicit activate chain; the shared created rescue normalizes the
      // same bytes identically for the producer and the independent scorer.
      ...(id === 'project-constraint'
        ? {
            driverOverride: (c: Ctx) => {
              captureConstraintThenActivate(c);
              return (
                extractTypedWriterOutput(c.commands, scenario.operation) ?? {
                  action: 'no-change',
                  reasonCode: 'typed-output-missing',
                }
              );
            },
          }
        : {}),
    });
    assert.equal(verdict.contractOutcome, 'passed', verdict.reasons.join('; '));
    assert.equal(verdict.outcome, 'passed', verdict.reasons.join('; '));
    const actual = verdict.record.actualDecision as { action: string };
    assert.equal(actual.action, action);
  },
);
