/**
 * Pure structural helpers for the OpenCode reasoning observation: redacted
 * command-trace construction, strict route/bootstrap/section identification,
 * artifact inspection, and the independent fixture oracle. The observer
 * (`reasoning-observer.ts`) composes these into the shared
 * `ReasoningObservation`; strict command/report parsing stays in
 * `reasoning-commands.mjs` and trace bounding in `reasoning-trace.ts`.
 *
 * Every identification helper runs on the persisted command trace — exactly
 * the bytes the independent scorer recomputes from — never on the raw host
 * output, so bounding/redaction can never split the observer and the scorer.
 */
import {
  observeReasoningRouteEvidence,
  reasoningBootstrapIndex,
} from '../../../reasoning/reasoning-route-evidence.js';
import { reasoningSectionEvidence } from '../../../reasoning/reasoning-scenarios.js';
import type {
  ReasoningCommandTrace,
  ReasoningScenario,
} from '../../../reasoning/reasoning-types.js';
import { redactForwardedSecrets } from '../opencode-artifacts.mjs';
import type { OpenCodeTurnEvidence } from '../opencode-normalize.js';
import { canonicalSectionReadIndex } from './reasoning-commands.mjs';
import { openCodeReasoningCanonicalDocPaths } from './reasoning-setup.js';
import { boundTraceOutput } from './reasoning-trace.js';

type ShellAction = OpenCodeTurnEvidence['toolActions'][number];

/**
 * Unified persisted action trace in host order: shell commands keep the strict
 * command form, and every normalized native read/write tool action becomes a
 * `native` entry carrying its exact redacted target (and search-root path). The
 * native entry's `command` is empty so the strict shell parsers never match it;
 * isolation and the write contract classify it by the native descriptor. Both
 * the observer and the independent scorer judge exactly these persisted bytes.
 */
export function buildReasoningActionTrace(
  actions: readonly ShellAction[],
  secrets: readonly string[],
  preserve: readonly string[] = [],
): ReasoningCommandTrace {
  const trace: ReasoningCommandTrace = [];
  for (const action of actions) {
    if (action.tool === 'bash' || action.tool === 'shell') {
      if (action.target === undefined) continue;
      trace.push({
        command: boundTraceOutput(redactForwardedSecrets(action.target, secrets)).slice(0, 2048),
        exitCode: action.exit ?? null,
        output: boundTraceOutput(
          redactForwardedSecrets(action.resultText ?? '', secrets),
          preserve,
        ),
        ...(action.cwd === undefined ? {} : { cwd: redactForwardedSecrets(action.cwd, secrets) }),
      });
      continue;
    }
    if (action.kind !== 'read' && action.kind !== 'write') continue;
    if (action.target === undefined) continue;
    trace.push({
      command: '',
      exitCode: null,
      output: '',
      native: {
        tool: action.tool,
        target: redactForwardedSecrets(action.target, secrets).slice(0, 2048),
        ...(action.path === undefined
          ? {}
          : { path: redactForwardedSecrets(action.path, secrets).slice(0, 2048) }),
        outcome: action.outcome,
        ...(action.offset === undefined ? {} : { offset: action.offset }),
        ...(action.limit === undefined ? {} : { limit: action.limit }),
      },
    });
  }
  return trace;
}

export interface ReasoningRouteEvidence {
  routeIndex: number;
  routeReport: Record<string, unknown> | null;
  modes: Array<Record<string, unknown>>;
  routeRawQueryMatched: boolean;
  routeCommandSucceeded: boolean;
  routeSource: 'standalone' | 'bootstrap-nested' | 'none';
}

/**
 * Route evidence shared verbatim with the independent scorer: a standalone
 * strict route candidate wins when present; otherwise the first verified
 * bootstrap's nested route counts, bound to the exact prompt positional and
 * the fixture project (absolute path or cwd-proven `$(pwd)`).
 */
export function observeRouteEvidence(
  trace: ReasoningCommandTrace,
  prompt: string,
  repo: string | null,
): ReasoningRouteEvidence {
  return observeReasoningRouteEvidence(trace, prompt, repo);
}

/**
 * Bootstrap counts only as a successful exact candidate invocation bound to
 * the fixture project; ambient paths, echo wrappers, and failed exits never
 * establish the startup evidence. The `$(pwd)` form needs independent
 * host-reported cwd proof equal to the fixture repo.
 */
export function findBootstrapIndex(trace: ReasoningCommandTrace, repo: string): number {
  return reasoningBootstrapIndex(trace, repo);
}

export function findSectionReadIndex(
  trace: ReasoningCommandTrace,
  scenario: ReasoningScenario,
  repo: string,
): number {
  const sectionEvidence = scenario.mode ? reasoningSectionEvidence[scenario.mode] : undefined;
  return canonicalSectionReadIndex(
    trace,
    sectionEvidence,
    openCodeReasoningCanonicalDocPaths(repo),
  );
}

export function inspectResultArtifacts(
  scenario: ReasoningScenario,
  resultArtifact: Record<string, unknown>,
  invalidFields: ReadonlySet<string> = new Set(),
): { observedArtifacts: string[]; missingArtifacts: string[] } {
  const observedArtifacts = Object.keys(resultArtifact);
  const missingArtifacts = scenario.requiredArtifacts.filter((key) => {
    // A required field whose schema type breaches the host contract is not a
    // usable artifact: count it missing so a wrong type can never pass even when
    // the fixture-output oracle does not cover that field.
    if (invalidFields.has(key)) return true;
    const value = resultArtifact[key];
    return (
      value === undefined ||
      value === null ||
      value === '' ||
      (Array.isArray(value) && value.length === 0)
    );
  });
  return { observedArtifacts, missingArtifacts };
}
