/**
 * Host-neutral persistence of Memory verification artifacts. Every sink is
 * redacted through the host-injected `redactEvidence` before bytes are saved;
 * digests and verdicts are computed from the saved (redacted) content so the
 * independent scorer recomputes identical results from the persisted artifacts.
 * Default hosts inject no redaction and persist evidence unchanged.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseMemoryCheckOutput } from '../contract/memory-check-verifier.js';
import type { HostCommandEvidence } from '../evidence/host-evidence.mjs';
import { digest } from '../state/memory-state.js';

export type RedactEvidence = (text: string) => string;

/** Default hosts persist evidence unchanged. */
export const identityRedaction: RedactEvidence = (text) => text;

/**
 * Persist host-neutral command evidence (redacted) for the independent scorer
 * and return the exact redacted values, so producer verification and scorer
 * recomputation always consume identical bytes.
 */
export function writeCommandEvidenceArtifact(
  recordDir: string,
  commands: readonly HostCommandEvidence[],
  redact: RedactEvidence,
): HostCommandEvidence[] {
  const redacted = commands.map((item) => ({
    ...item,
    command: redact(item.command),
    output: redact(item.output),
  }));
  writeFileSync(join(recordDir, 'commands.json'), `${JSON.stringify(redacted, null, 2)}\n`);
  return redacted;
}

type RunCommand = (
  command: string,
  args: string[],
  options?: { cwd?: string; env?: NodeJS.ProcessEnv },
) => { status: number | null; stdout: string; stderr: string };

export interface MemoryCheckVerifierInput {
  scope: 'global' | 'project';
  repo: string;
  recordDir: string;
  nodeBin: string;
  harnessBin: string;
  env: NodeJS.ProcessEnv;
  run: RunCommand;
}

/**
 * Run the independent `krx memory check` verifier and persist its redacted
 * capture. The sha256 binds the exact saved bytes and the verdict is recomputed
 * from the saved stdout, never from the raw (possibly secret-bearing) capture.
 */
export function runMemoryCheckVerifier(
  input: MemoryCheckVerifierInput,
  redact: RedactEvidence = identityRedaction,
): {
  status: 'passed' | 'failed';
  record: { command: string; exitCode: number; passed: boolean; sha256: string };
} {
  const verifierScope = input.scope === 'global' ? 'global' : input.repo;
  const result = input.run(
    input.nodeBin,
    [input.harnessBin, 'memory', 'check', verifierScope, '--json'],
    { cwd: input.repo, env: input.env },
  );
  const artifact = JSON.stringify({
    status: result.status,
    stdout: redact(result.stdout),
    stderr: redact(result.stderr),
  });
  const saved = `${artifact}\n`;
  writeFileSync(join(input.recordDir, 'verifier.json'), saved);
  const captured = JSON.parse(artifact) as { status: number | null; stdout: string };
  const status: 'passed' | 'failed' = parseMemoryCheckOutput(captured.status, captured.stdout)
    ? 'passed'
    : 'failed';
  return {
    status,
    record: {
      command: `${input.nodeBin} ${input.harnessBin} memory check ${verifierScope} --json`,
      exitCode: result.status ?? 70,
      passed: status === 'passed',
      sha256: digest(saved),
    },
  };
}
