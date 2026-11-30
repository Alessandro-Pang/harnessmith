/**
 * Codex Memory host turn execution. Adapter-side concern: builds the bounded
 * Codex `exec` invocation with explicit medium reasoning effort and the global
 * memory directory added to the sandbox. The shared `parseMemoryCheckOutput`
 * verifier lives in `src/memory/contract/memory-check-verifier`.
 */

import { type RunHostProcess, runBoundedHostProcess } from '../../../runner/host-process.js';
import { buildCodexInvocation } from '../transport/codex-invocation.js';

export function executeMemoryHostTurn(options: {
  workspace: string;
  memoryParent: string;
  model: string;
  prompt: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  maxOutputBytes: number;
  runProcess?: RunHostProcess;
}) {
  const invocation = buildCodexInvocation(options);
  invocation.args.splice(
    1,
    0,
    '-c',
    'model_reasoning_effort="medium"',
    '--add-dir',
    options.memoryParent,
  );
  invocation.env = options.env;
  return (options.runProcess ?? runBoundedHostProcess)({
    invocation,
    prompt: options.prompt,
    signal: options.signal,
    maxOutputBytes: options.maxOutputBytes,
  });
}
