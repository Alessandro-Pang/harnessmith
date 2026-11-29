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
