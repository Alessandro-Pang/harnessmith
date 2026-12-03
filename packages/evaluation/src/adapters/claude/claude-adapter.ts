import type { RunHostProcess } from '../../runner/host-process.js';
import { attemptDirectory } from '../../suites/evidence/eval-suite-evidence.js';
import type { HostAdapter, HostProbeResult } from '../host-adapter.js';
import { isClaudeCoreCase } from './claude-core.js';
import { type ClaudeProbeResult, claudeProbeAsHostProbe, probeClaudeCli } from './claude-probe.js';
import { executeClaudeMemoryCase } from './claude-scenario.js';
import {
  type ClaudeCapabilityFlags,
  DEFAULT_CLAUDE_CAPABILITIES,
  type RunClaudeProcess,
  runBoundedClaudeProcess,
} from './claude-transport.js';

export interface ClaudeAdapterDeps {
  /** Injectable real-process transport; tests never call the Claude model. */
  runProcess?: RunClaudeProcess;
  /** Injectable semantic-judge transport for the Memory recall behavior review;
   *  tests never call a judge model. The shared strict judge orchestration still runs. */
  runJudgeProcess?: RunHostProcess;
  /** Injectable probe; the default only runs `claude --version` and `--help`. */
  probe?: () => Promise<ClaudeProbeResult>;
}

/**
 * Claude Code HostAdapter (design §5.1, Phase 5 second host). Executes only the
 * declared Core memory subset through official `claude -p` non-interactive
 * turns with structured stream-json output, explicit session id/resume, and
 * bounded permissions; dangerous bypass is never used. Scenario prompts,
 * fixtures, and oracles are shared with every other host.
 *
 * The suite owns unsupported-case classification (`evaluator-inconclusive`);
 * the defensive branch below keeps direct adapter use fail-closed as well.
 */
export function createClaudeAdapter(deps: ClaudeAdapterDeps = {}): HostAdapter {
  let capabilities: ClaudeCapabilityFlags = DEFAULT_CLAUDE_CAPABILITIES;
  const probe = async (): Promise<HostProbeResult> => {
    const result = await (deps.probe ?? probeClaudeCli)();
    if (result.available) capabilities = result.capabilities;
    return claudeProbeAsHostProbe(result);
  };
  return {
    id: 'claude-code',
    // Declared effort policy; passed as `--effort medium` only when probed support exists.
    reasoningEffort: 'medium',
    probe,
    execute: async (entry, attempt, context) => {
      if (!isClaudeCoreCase(entry)) {
        return { outcome: 'evaluator-inconclusive', termination: 'semantic-review-required' };
      }
      return executeClaudeMemoryCase({
        entry,
        attempt,
        context,
        outputDir: attemptDirectory(context.outputDir, entry, attempt.attempt),
        runProcess: deps.runProcess ?? runBoundedClaudeProcess,
        ...(deps.runJudgeProcess ? { runJudgeProcess: deps.runJudgeProcess } : {}),
        capabilities,
      });
    },
  };
}
