/**
 * OpenCode reasoning host turn execution (adapter-side transport concern).
 * Builds the official bounded `opencode run` invocation with the exact catalog
 * prompt; `--auto` is never used. OpenCode has no sandbox directory flags, so
 * the shared `memoryParent` input needs no extra transport surface.
 */
import type { HostProcessCapture } from '../../../runner/host-process.js';
import { buildOpenCodeInvocation, runBoundedOpenCodeProcess } from '../opencode-transport.js';

export function executeOpenCodeReasoningTurn(options: {
  workspace: string;
  memoryParent: string;
  model: string;
  prompt: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  maxOutputBytes: number;
}): Promise<HostProcessCapture> {
  const invocation = buildOpenCodeInvocation({
    model: options.model,
    workspace: options.workspace,
    prompt: options.prompt,
  });
  invocation.env = options.env;
  return runBoundedOpenCodeProcess({
    invocation,
    prompt: options.prompt,
    signal: options.signal,
    maxOutputBytes: options.maxOutputBytes,
  });
}
