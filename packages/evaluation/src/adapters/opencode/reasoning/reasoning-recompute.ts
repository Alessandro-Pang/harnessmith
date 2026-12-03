/**
 * Independent trace recomputation for the OpenCode reasoning scorer. Every
 * structural boolean is re-derived from the persisted commandTrace with the
 * same strict parsers the observer uses. The fixture root is reconstructed
 * from the canonical installed document path observed in the trace, and the
 * bootstrap project binding is cross-checked against it and must precede the
 * route. The write position only comes from a proven inline-eval write (a real
 * before/after artifact transition); unrecognized mutations invalidate it
 * exactly as in the observer.
 */
import { isAbsolute, join } from 'node:path';
import {
  observeReasoningRouteEvidence,
  reasoningBootstrapIndex,
} from '../../../reasoning/reasoning-route-evidence.js';
import { reasoningSectionEvidence } from '../../../reasoning/reasoning-scenarios.js';
import type {
  ReasoningCommandTrace,
  ReasoningScenario,
} from '../../../reasoning/reasoning-types.js';
import {
  canonicalSectionReadIndex,
  sectionGrepReaderPath,
  sectionReaderPath,
} from './reasoning-commands.mjs';
import {
  provenResultWriteIndex,
  type ResultWriteObservationEnvelope,
  reasoningResultWriteUncertain,
} from './reasoning-result-write.mjs';
import {
  openCodeReasoningCandidateDocRelativePath,
  openCodeReasoningCanonicalDocPaths,
  openCodeReasoningCanonicalDocRelativePath,
} from './reasoning-setup.js';

export type OpenCodeReasoningTraceEvidence = {
  routeJson: boolean;
  modeHit: boolean;
  activationMatched: boolean;
  reasoningSectionRead: boolean;
  routeRawQueryMatched: boolean;
  routeCommandSucceeded: boolean;
  bootstrapCommandSucceeded: boolean;
  bootstrapBeforeRoute: boolean;
  sectionReadBeforeResult: boolean;
  reasoningModeCount: number;
  resultWriteProven: boolean;
  resultWriteUncertain: boolean;
};

/**
 * The document target of one trace entry: a strict non-programmable shell reader's
 * sole file argument (or a targeted bounded section grep's file argument), or a
 * native `read` descriptor's exact target. Null otherwise.
 */
function entryDocTarget(entry: ReasoningCommandTrace[number]): string | null {
  if (entry.native) {
    return entry.native.tool === 'read' ? entry.native.target : null;
  }
  return sectionReaderPath(entry.command) ?? sectionGrepReaderPath(entry.command);
}

/**
 * Reconstruct the canonical installed document path from the trace: the first
 * shell reader or native read whose target is an absolute path with an exact
 * accepted installed suffix (HOME install copy or candidate-extracted copy). The
 * observer knows the fixture repo; the scorer only has the trace, so the layout
 * contract is re-derived from it. Both layouts are evaluator-controlled genuine
 * copies; a model-created copy inside the repo never matches.
 */
function deriveCanonicalDocPath(trace: ReasoningCommandTrace): string | null {
  const suffixes = [
    openCodeReasoningCanonicalDocRelativePath,
    openCodeReasoningCandidateDocRelativePath,
  ];
  for (const entry of trace) {
    const candidate = entryDocTarget(entry);
    if (!candidate || !isAbsolute(candidate)) continue;
    for (const suffix of suffixes) {
      if (!candidate.endsWith(suffix)) continue;
      const boundary = candidate.charAt(candidate.length - suffix.length - 1);
      if (boundary !== '/' && boundary !== '\\') continue;
      const root = candidate.slice(0, candidate.length - suffix.length);
      if (openCodeReasoningCanonicalDocPaths(join(root, 'repo')).includes(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

/**
 * The fixture repo reconstructed from the canonical installed document path,
 * or null when no section read establishes the layout. The shared route and
 * bootstrap contracts bind `--project` (and the cwd-proven `$(pwd)` form)
 * against it exactly as the observer does against the known fixture repo.
 */
export function openCodeFixtureRepoFromTrace(trace: ReasoningCommandTrace): string | null {
  return deriveFixtureRepo(deriveCanonicalDocPath(trace));
}

function deriveFixtureRepo(canonicalDocPath: string | null): string | null {
  if (!canonicalDocPath) return null;
  const suffix = [
    openCodeReasoningCanonicalDocRelativePath,
    openCodeReasoningCandidateDocRelativePath,
  ].find((candidate) => canonicalDocPath.endsWith(candidate));
  if (!suffix) return null;
  return join(canonicalDocPath.slice(0, canonicalDocPath.length - suffix.length), 'repo');
}

export function recomputeOpenCodeReasoningEvidence(
  commandTrace: ReasoningCommandTrace,
  scenario: ReasoningScenario,
  observation: ResultWriteObservationEnvelope | null | undefined,
): OpenCodeReasoningTraceEvidence {
  const canonicalDocPath = deriveCanonicalDocPath(commandTrace);
  const repo = deriveFixtureRepo(canonicalDocPath);
  const routeEvidence = observeReasoningRouteEvidence(commandTrace, scenario.prompt, repo);
  const { routeIndex, routeReport, modes, routeRawQueryMatched, routeCommandSucceeded } =
    routeEvidence;
  const activation = scenario.mode ? modes.find((mode) => mode.mode === scenario.mode) : undefined;
  const sectionEvidence = scenario.mode ? reasoningSectionEvidence[scenario.mode] : undefined;
  const sectionIndex = canonicalSectionReadIndex(
    commandTrace,
    sectionEvidence,
    repo ? openCodeReasoningCanonicalDocPaths(repo) : [],
  );
  const bootstrapIndex = reasoningBootstrapIndex(commandTrace, repo);
  const resultIndex = provenResultWriteIndex(commandTrace, observation);
  return {
    routeJson: Boolean(routeReport),
    modeHit: Boolean(activation),
    activationMatched: Boolean(activation && activation.activation === scenario.activation),
    reasoningSectionRead: sectionIndex >= 0,
    routeRawQueryMatched,
    routeCommandSucceeded,
    bootstrapCommandSucceeded: bootstrapIndex >= 0,
    bootstrapBeforeRoute: bootstrapIndex >= 0 && routeIndex >= 0 && bootstrapIndex <= routeIndex,
    sectionReadBeforeResult:
      sectionIndex >= 0 &&
      routeIndex >= 0 &&
      resultIndex > sectionIndex &&
      sectionIndex > routeIndex,
    reasoningModeCount: modes.length,
    resultWriteProven: resultIndex >= 0,
    resultWriteUncertain: reasoningResultWriteUncertain(commandTrace, observation),
  };
}
