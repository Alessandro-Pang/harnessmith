/**
 * Host-neutral parser for the independent `krx memory check` verifier output.
 * Shared by producers and the independent scorer; it only reads the CLI's
 * structured result, never a model transcript.
 */
export function parseMemoryCheckOutput(status: number | null, stdout: string): boolean {
  if (status !== 0) return false;
  try {
    const value = JSON.parse(stdout) as { version?: unknown; valid?: unknown } | null;
    // Schema 1 Markdown roots and schema 2 managed storage both report `valid`.
    return (value?.version === 1 || value?.version === 2) && value?.valid === true;
  } catch {
    return false;
  }
}

/**
 * Per-scenario expectation for the independent `memory check`. Most scenarios require
 * a healthy store, but the fault fixtures (repair missing-body, writer-failure-recovery
 * symbolic-link) deliberately seed a broken store: there the check MUST fail closed and
 * surface the fault, and a passing/healthy check would mean the fault was hidden or
 * silently repaired. Derived from the frozen state contract so the producer and the
 * independent scorer evaluate the real check identically — never an injected verdict.
 */
export type MemoryCheckExpectation = 'healthy' | 'fault-visible';

const faultTriggers = new Set(['missing-body', 'symbolic-link']);

export function memoryCheckExpectationFor(
  contract: { kind?: string; trigger?: string } | undefined,
): MemoryCheckExpectation {
  return contract?.kind === 'typed-report' && faultTriggers.has(contract.trigger ?? '')
    ? 'fault-visible'
    : 'healthy';
}

/** Whether the real check outcome meets the scenario expectation. */
export function memoryCheckMetExpectation(
  realPassed: boolean,
  expectation: MemoryCheckExpectation,
): boolean {
  return expectation === 'healthy' ? realPassed : !realPassed;
}
