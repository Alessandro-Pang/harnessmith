import { fileURLToPath } from 'node:url';
import { execa } from 'execa';
import { whichCommand } from 'which-command';
import { repositoryRoot } from '../../records/eval-fingerprint.js';
import {
  executeSuiteCase,
  type SuiteCaseEntries,
} from '../../suites/execution/eval-suite-process.js';
import type { HostAdapter, HostProbeResult } from '../host-adapter.js';

/** Codex disposable evaluator entries bound into the host-neutral suite dispatcher. */
const codexCaseEntries: SuiteCaseEntries = {
  behavior: fileURLToPath(new URL('./scenario/eval-codex-scenario.mjs', import.meta.url)),
  memory: fileURLToPath(new URL('./memory/eval-codex-memory-scenario.mjs', import.meta.url)),
  reasoning: fileURLToPath(new URL('./reasoning/reasoning-process.ts', import.meta.url)),
};

async function probeCodexCli(): Promise<HostProbeResult> {
  const executable = await whichCommand('codex', { cwd: repositoryRoot });
  if (!executable) return { available: false, reason: 'Codex CLI is unavailable' };
  const result = await execa(executable, ['--version'], {
    cwd: repositoryRoot,
    timeout: 10_000,
    maxBuffer: 64 * 1024,
    reject: false,
  });
  if (result.exitCode !== 0 || !result.stdout.trim())
    return { available: false, reason: 'Codex CLI version probe failed' };
  return { available: true, version: result.stdout.trim() };
}

/**
 * First HostAdapter implementation. Codex process launch, auth isolation,
 * JSONL capture, resume, and compaction live in the bounded transport and the
 * disposable per-scenario evaluator processes (`eval-suite-process.ts` and the
 * scenario/memory/reasoning entries); this adapter only binds them to the
 * shared host-neutral suite contract.
 *
 * Suite-level `prepare`/`dispose` are intentionally absent: installation scope,
 * CODEX_HOME auth isolation, and sandbox setup are prepared and cleaned inside
 * each disposable scenario fixture, and the adapter holds no persistent host
 * resources between attempts.
 */
export function createCodexAdapter(): HostAdapter {
  return {
    id: 'codex',
    reasoningEffort: 'medium',
    probe: probeCodexCli,
    execute: (entry, attempt, context) =>
      executeSuiteCase(context, entry, attempt, codexCaseEntries),
  };
}
