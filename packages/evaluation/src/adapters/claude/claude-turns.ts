import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  materializeScenarioPrompt,
  redactSyntheticSecret,
} from '../../memory/capture/memory-capture-probes.js';
import { sanitizeAndBoundClaudeArtifact } from './claude-artifacts.js';
import { isClaudeFreshSessionScenario } from './claude-core.js';
import type { ClaudeFixture } from './claude-fixture.js';
import { type ClaudeTurnEvidence, normalizeClaudeTurn } from './claude-normalize.js';
import {
  buildClaudeInvocation,
  type ClaudeCapabilityFlags,
  type ClaudeProcessCapture,
  type RunClaudeProcess,
} from './claude-transport.js';

export interface ClaudeTurnOutput {
  prompt: string;
  sessionId: string;
  resumed: boolean;
  capture: ClaudeProcessCapture;
  evidence?: ClaudeTurnEvidence;
}

function persistTurn(recordDir: string, index: number, output: ClaudeTurnOutput): void {
  const { capture } = output;
  const envelope = {
    status: capture.kind === 'completed' ? 0 : 'exitCode' in capture ? capture.exitCode : null,
    kind: capture.kind,
    reason: 'reason' in capture ? capture.reason : null,
    stdout: 'stdout' in capture ? capture.stdout : '',
    stderr: 'stderr' in capture ? capture.stderr : '',
    prompt: redactSyntheticSecret(output.prompt),
    sessionId: output.sessionId,
    resumed: output.resumed,
    evidence: output.evidence ?? null,
  };
  writeFileSync(
    join(recordDir, `host-${index}.json`),
    sanitizeAndBoundClaudeArtifact(JSON.stringify(envelope, null, 2), 3 * 1024 * 1024).content,
  );
}

/**
 * Execute the catalog prompt variants as official `claude -p` turns. The first
 * turn pins a fresh session id; follow-up turns resume that session, except
 * fresh-session scenarios where every turn must start without prior history.
 * The prompt text is never rewritten; only the synthetic secret placeholder is
 * materialized at run time (the catalog stores the placeholder, never a token).
 */
export async function runClaudeTurns(input: {
  fixture: ClaudeFixture;
  model: string;
  signal: AbortSignal;
  maxOutputBytes: number;
  capabilities: ClaudeCapabilityFlags;
  runProcess: RunClaudeProcess;
}): Promise<ClaudeTurnOutput[]> {
  const { fixture, model, signal, maxOutputBytes, capabilities, runProcess } = input;
  if (fixture.scenario.promptVariants[fixture.variant] === undefined)
    throw new Error('Missing catalog prompt variant');
  const prompt = materializeScenarioPrompt(fixture.scenario, fixture.variant);
  const freshSession = isClaudeFreshSessionScenario(fixture.scenario.id);
  const outputs: ClaudeTurnOutput[] = [];
  let activeSessionId = randomUUID();
  for (let turn = 0; turn < Math.max(1, fixture.scenario.setup.taskCount); turn += 1) {
    const resumed = turn > 0 && !freshSession;
    if (turn > 0 && freshSession) activeSessionId = randomUUID();
    const invocation = buildClaudeInvocation({
      model,
      workspace: fixture.repo,
      addDirs: [dirname(fixture.memory)],
      ...(resumed ? { resumeSessionId: activeSessionId } : { sessionId: activeSessionId }),
      capabilities,
    });
    if (!fixture.env) throw new Error('Claude fixture environment is not initialized');
    invocation.env = fixture.env;
    const capture = await runProcess({ invocation, prompt, signal, maxOutputBytes });
    const evidence = capture.kind === 'completed' ? normalizeClaudeTurn(capture.stdout) : undefined;
    if (evidence?.sessionId && evidence.sessionId !== activeSessionId) {
      evidence.completed = false;
      evidence.completionError = 'session-id-mismatch';
    }
    const output: ClaudeTurnOutput = {
      prompt,
      sessionId: activeSessionId,
      resumed,
      capture,
      ...(evidence ? { evidence } : {}),
    };
    outputs.push(output);
    persistTurn(fixture.recordDir, outputs.length, output);
    if (capture.kind !== 'completed' || evidence?.completed !== true) break;
  }
  return outputs;
}
