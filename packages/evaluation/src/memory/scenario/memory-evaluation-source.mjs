/**
 * Evaluator-repository access detection over every Memory Host turn. A binding with native
 * tool evidence supplies `accessTrace`; the others are classified by their command evidence.
 */
import { evaluationSourceAccesses } from '../../support/evaluation-source-access.ts';

/**
 * @param {Pick<import('./memory-scenario-setup.mjs').MemoryScenarioHost, 'accessTrace' | 'commandEvidence'>} host
 * @param {unknown[]} outputs
 * @param {string} repo
 * @returns {Array<{ turn: number, path: string }>} Once per 1-based turn and path.
 */
export function memoryEvaluationSourceAccesses(host, outputs, repo) {
  const entries = outputs.flatMap((output, index) => {
    const trace =
      host.accessTrace?.(output) ??
      host.commandEvidence(output).map(({ command }) => ({ command }));
    return trace.map((access) => ({ turn: index + 1, access }));
  });
  const found = evaluationSourceAccesses(
    entries.map(({ access }) => access),
    repo,
  ).map(({ index, path }) => ({ turn: entries[index]?.turn ?? 0, path }));
  return [...new Map(found.map((access) => [`${access.turn}\0${access.path}`, access])).values()];
}
