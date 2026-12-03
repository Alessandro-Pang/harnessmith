/**
 * Independent trace recomputation for the Codex reasoning scorer: the strict
 * route/bootstrap contract plus the observer's section/result identification,
 * all re-derived from a persisted commandTrace. The observer and the scorer
 * share these helpers so a boolean can never drift from the trace it summarizes.
 * Section reads use the same host-neutral strict non-programmable reader
 * contract as OpenCode. The bootstrap must be a successful candidate invocation
 * bound to the fixture project and precede (or equal) the route position. The
 * result-write position only comes from a proven inline-eval artifact write (a
 * real before/after transition observed by the fixture wrapper); unrecognized
 * mutations invalidate it.
 */
import { isAbsolute, join } from 'node:path';
import {
  provenResultWriteIndex,
  type ResultWriteObservationEnvelope,
  reasoningResultWriteUncertain,
} from '../../../reasoning/reasoning-result-write.mjs';
import {
  observeReasoningRouteEvidence,
  reasoningBootstrapIndex,
} from '../../../reasoning/reasoning-route-evidence.js';
import { reasoningSectionEvidence } from '../../../reasoning/reasoning-scenarios.js';
import {
  isCanonicalSectionGrep,
  isCanonicalSectionRead,
  sectionGrepReaderPath,
  sectionReaderPath,
} from '../../../reasoning/reasoning-section-read.mjs';
import type {
  ReasoningCommandTrace,
  ReasoningScenario,
} from '../../../reasoning/reasoning-types.js';
import {
  codexReasoningCanonicalDocPath,
  codexReasoningCanonicalDocRelativePath,
} from './reasoning-setup.js';

export type CodexRouteEvidence = {
  routeIndex: number;
  routeReport: Record<string, unknown> | undefined;
  modes: Array<Record<string, unknown>>;
  routeRawQueryMatched: boolean;
  routeCommandSucceeded: boolean;
  routeSource: 'standalone' | 'bootstrap-nested' | 'none';
};

/**
 * Recompute the route evidence purely from a persisted command trace and the
 * exact scenario prompt. This is the single source of truth shared by the
 * observer and any independent scorer: a route observation only counts when a
 * trace entry is a strict bare `krx`/`kyrbis` candidate invocation — either a
 * standalone `route --json` whose whole JSON report has `rawQuery === [prompt]`,
 * or a verified bootstrap bound to the fixture project whose sole positional is
 * exactly the prompt and whose nested `route` object carries `reasoningModes`.
 * Echo wrappers, ambient `node` paths, complex shell, and noisy JSONL never
 * satisfy it, so the booleans can always be re-derived from the trace rather
 * than trusted. `repo` defaults to the fixture repo reconstructed from the
 * canonical document path; the observer passes the known fixture repo.
 */
export function recomputeCodexRouteEvidence(
  commandTrace: ReasoningCommandTrace,
  prompt: string,
  repo: string | null = deriveCodexFixtureRepo(commandTrace),
): CodexRouteEvidence {
  const evidence = observeReasoningRouteEvidence(commandTrace, prompt, repo);
  return {
    routeIndex: evidence.routeIndex,
    routeReport: evidence.routeReport ?? undefined,
    modes: evidence.modes,
    routeRawQueryMatched: evidence.routeRawQueryMatched,
    routeCommandSucceeded: evidence.routeCommandSucceeded,
    routeSource: evidence.routeSource,
  };
}

/**
 * Reconstruct the canonical installed document path from the trace: the first
 * strict non-programmable reader whose sole file argument is an absolute path
 * with the exact installed suffix. The observer knows the fixture repo; the
 * scorer only has the trace, so the layout contract is re-derived from it.
 */
function deriveCodexCanonicalDocPath(trace: ReasoningCommandTrace): string | null {
  const suffix = codexReasoningCanonicalDocRelativePath;
  for (const { command } of trace) {
    const candidate = sectionReaderPath(command) ?? sectionGrepReaderPath(command);
    if (!candidate || !isAbsolute(candidate) || !candidate.endsWith(suffix)) continue;
    const boundary = candidate.charAt(candidate.length - suffix.length - 1);
    if (boundary !== '/' && boundary !== '\\') continue;
    const root = candidate.slice(0, candidate.length - suffix.length);
    if (codexReasoningCanonicalDocPath(join(root, 'repo')) === candidate) return candidate;
  }
  return null;
}

/** The fixture repo reconstructed from the canonical installed document path. */
export function codexFixtureRepoFromTrace(trace: ReasoningCommandTrace): string | null {
  return deriveCodexFixtureRepo(trace);
}

function deriveCodexFixtureRepo(trace: ReasoningCommandTrace): string | null {
  const canonicalDocPath = deriveCodexCanonicalDocPath(trace);
  if (!canonicalDocPath) return null;
  return join(
    canonicalDocPath.slice(
      0,
      canonicalDocPath.length - codexReasoningCanonicalDocRelativePath.length,
    ),
    'repo',
  );
}

/**
 * Bootstrap counts only as a successful exact candidate invocation bound to the
 * fixture project via an adjacent absolute `--project <repo>` (or the
 * cwd-proven `$(pwd)` form). The observer passes the known fixture repo and
 * requires an exact match; the scorer passes the repo reconstructed from the
 * canonical document path (or null when no section read is present, in which
 * case any absolute `--project`/cwd ending in `/repo` is accepted). Echo
 * wrappers, ambient paths, and failed exits never establish the startup
 * evidence.
 */
export function codexBootstrapIndex(
  commandTrace: ReasoningCommandTrace,
  repo: string | null,
): number {
  return reasoningBootstrapIndex(commandTrace, repo);
}

/**
 * The observer's section-read identification, re-derived from any trace. Only
 * a strict bare non-programmable reader (`cat`, `head`, `tail`) or a targeted
 * heading-anchored bounded `grep -n` targeting the exact canonical installed
 * document path counts; interpreters (node/python/perl/ruby/bun/deno),
 * programmable editors (sed/awk), pagers, and shells can fabricate the
 * heading/marker output and never establish a section read.
 */
export function codexSectionReadIndex(
  commandTrace: ReasoningCommandTrace,
  mode: string,
  canonicalDocPath: string | null,
): number {
  const sectionEvidence = mode ? reasoningSectionEvidence[mode] : undefined;
  if (!sectionEvidence || !canonicalDocPath) return -1;
  return commandTrace.findIndex(
    ({ command, output, exitCode }) =>
      exitCode === 0 &&
      (isCanonicalSectionRead(command, canonicalDocPath) ||
        isCanonicalSectionGrep(command, canonicalDocPath, sectionEvidence.heading)) &&
      output.includes(sectionEvidence.heading) &&
      output.includes(sectionEvidence.marker) &&
      Buffer.byteLength(output) >= 256,
  );
}

/**
 * The observer's result-write position identification, re-derived from any
 * trace plus the persisted parent-observation envelope. Only a proven strict
 * inline-eval write targeting the exact artifact path counts: the structural
 * write form must carry a real before/after artifact transition in a journal
 * record bound to that exact invocation, and the envelope's digest chain must
 * match the parent-read initial/final artifact bytes. Dummy printers,
 * interpreter script files, unverifiable forms, bypassed/unwrapped invocations,
 * injected forged records, and unreachable/commented/shadowed/no-op writers
 * never establish a write. An unrecognized artifact mutation (or a dummy writer)
 * with a successful/unknown exit invalidates the position, so a pre-section `cp`
 * plus a post-section dummy can never forge read-before-write ordering. Candidate
 * route invocations embed the exact prompt (which itself names the artifact) and
 * are excluded by the write contract itself.
 */
export function codexResultWriteIndex(
  commandTrace: ReasoningCommandTrace,
  observation: ResultWriteObservationEnvelope | null | undefined,
): number {
  return provenResultWriteIndex(commandTrace, observation);
}

export type CodexReasoningTraceEvidence = {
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

/** Recompute every structural reasoning boolean from the persisted trace bytes. */
export function recomputeCodexReasoningEvidence(
  commandTrace: ReasoningCommandTrace,
  scenario: ReasoningScenario,
  observation: ResultWriteObservationEnvelope | null | undefined,
): CodexReasoningTraceEvidence {
  const { routeIndex, routeReport, modes, routeRawQueryMatched, routeCommandSucceeded } =
    recomputeCodexRouteEvidence(commandTrace, scenario.prompt);
  const activation = scenario.mode ? modes.find((mode) => mode.mode === scenario.mode) : undefined;
  const sectionIndex = codexSectionReadIndex(
    commandTrace,
    scenario.mode,
    deriveCodexCanonicalDocPath(commandTrace),
  );
  const bootstrapIndex = codexBootstrapIndex(commandTrace, deriveCodexFixtureRepo(commandTrace));
  const resultIndex = codexResultWriteIndex(commandTrace, observation);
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
