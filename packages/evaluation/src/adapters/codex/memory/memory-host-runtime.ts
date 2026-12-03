/**
 * Codex Memory host turn execution. Adapter-side concern: builds the bounded
 * Codex `exec` invocation with explicit medium reasoning effort and the global
 * memory directory added to the sandbox. The shared `parseMemoryCheckOutput`
 * verifier lives in `src/memory/contract/memory-check-verifier`.
 *
 * Session contract: a fresh turn defaults to `--ephemeral`; when a later turn
 * must resume it, the caller passes `ephemeral: false` so the session persists.
 * A resume turn passes the exact prior `threadId` and is built as `exec resume`.
 */

import {
  type HostProcessInvocation,
  type RunHostProcess,
  runBoundedHostProcess,
} from '../../../runner/host-process.js';
import { buildCodexInvocation } from '../transport/codex-invocation.js';
import { buildCodexTurn } from '../transport/codex-turn.mjs';

export function executeMemoryHostTurn(options: {
  workspace: string;
  memoryParent: string;
  model: string;
  prompt: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  maxOutputBytes: number;
  runProcess?: RunHostProcess;
  /** Resume the exact prior Codex thread instead of starting a fresh session. */
  threadId?: string;
  /** Fresh turns default to ephemeral; set false when a later turn resumes. */
  ephemeral?: boolean;
}) {
  const invocation: HostProcessInvocation = options.threadId
    ? {
        executable: 'codex',
        args: buildCodexTurn({
          threadId: options.threadId,
          model: options.model,
          repo: options.workspace,
          writable: true,
          additionalDirs: [options.memoryParent],
          configOverrides: ['model_reasoning_effort="medium"'],
        }),
        cwd: options.workspace,
      }
    : buildCodexInvocation(options);
  if (!options.threadId) {
    invocation.args.splice(
      1,
      0,
      '-c',
      'model_reasoning_effort="medium"',
      '--add-dir',
      options.memoryParent,
    );
    if (options.ephemeral === false) {
      invocation.args = invocation.args.filter((arg) => arg !== '--ephemeral');
    }
  }
  invocation.env = options.env;
  return (options.runProcess ?? runBoundedHostProcess)({
    invocation,
    prompt: options.prompt,
    signal: options.signal,
    maxOutputBytes: options.maxOutputBytes,
  });
}
