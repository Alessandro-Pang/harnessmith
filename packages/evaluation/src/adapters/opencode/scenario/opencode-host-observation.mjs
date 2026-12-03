/**
 * OpenCode behavior host observation (adapter-side transport/session concern).
 * Plans official `opencode run --standalone --format json` turns, executes them
 * through the bounded OpenCode transport, and exposes the normalized shared-shape
 * transcript as the turn stdout. The raw wire capture is persisted separately with
 * provider-secret redaction; `--auto` is never used and the exact catalog prompt
 * is always the final positional argument.
 *
 * @typedef {{ repo: string, scenarioId: string, nodeBin: string, model: string, host: string, home: string, commonEnv: Record<string, string>, configHomePath: () => string, scenarioSignal: AbortSignal, maxOutputBytes: number, memory: string, personal: string }} HostObservationConfig
 * @typedef {import('../../../scenarios/support/types.mjs').HostInvocation} HostInvocation
 * @typedef {{ envOverrides: Record<string, string>, hostVersion: string, modelVersion: string, turn?: number, runProcess?: import('../opencode-transport.ts').RunOpenCodeProcess, persistCapture?: (turn: number, content: string) => void }} OpenCodeHostState
 */
import {
  forwardedProviderSecrets,
  redactForwardedSecrets,
  sanitizeAndBoundOpenCodeArtifact,
} from '../opencode-artifacts.mjs';
import { buildOpenCodeTurnArgs, runBoundedOpenCodeProcess } from '../opencode-transport.ts';
import { evaluateOpenCodeTurnCompletion } from './opencode-completion.ts';
import {
  normalizeOpenCodeStdout,
  parseOpenCodeJsonl,
  sharedJsonEvents,
} from './opencode-events.mjs';

/**
 * @param {HostObservationConfig} config
 * @param {OpenCodeHostState} state
 * @param {string | null} threadId
 * @param {boolean} _persistent
 * @param {string[]} [configOverrides]
 */
function hostCommand(config, state, threadId, _persistent, configOverrides = []) {
  if (configOverrides.length > 0) {
    throw new Error(
      'OpenCode Host Eval does not accept host config overrides; forced-compaction instrumentation is Codex-only',
    );
  }
  return {
    command: 'opencode',
    args: buildOpenCodeTurnArgs({
      model: config.model,
      ...(threadId ? { sessionId: threadId } : {}),
    }),
    env: { ...config.commonEnv, HOME: config.home, ...state.envOverrides },
    version: state.hostVersion,
    model: config.model,
    modelVersion: state.modelVersion,
  };
}

/**
 * @param {HostObservationConfig} config
 * @param {OpenCodeHostState} state
 * @param {HostInvocation} invocation
 * @param {string} prompt
 * @returns {Promise<import('../../../scenarios/support/types.mjs').HostResult>}
 */
async function runHostCommand(config, state, invocation, prompt) {
  const args = [...invocation.args, prompt];
  if (args.includes('--auto')) throw new Error('OpenCode Host Eval forbids --auto');
  const capture = await (state.runProcess ?? runBoundedOpenCodeProcess)({
    invocation: {
      executable: invocation.command,
      args,
      cwd: config.repo,
      env: invocation.env,
    },
    prompt,
    signal: config.scenarioSignal,
    maxOutputBytes: config.maxOutputBytes,
  });
  const secrets = forwardedProviderSecrets(invocation.env ?? {}, process.env);
  state.turn = (state.turn ?? 0) + 1;
  if (capture.kind === 'completed') {
    const normalized = normalizeOpenCodeStdout(capture.stdout);
    if (normalized.evidence.model) state.modelVersion = normalized.evidence.model;
    state.persistCapture?.(
      state.turn,
      sanitizeAndBoundOpenCodeArtifact(
        JSON.stringify(
          {
            turn: state.turn,
            command: invocation.command,
            args,
            capture: { ...capture, stdout: redactForwardedSecrets(capture.stdout, secrets) },
          },
          null,
          2,
        ),
        3 * 1024 * 1024,
        invocation.env ?? {},
      ).content,
    );
    const sessionIndex = invocation.args.indexOf('--session');
    const requestedSession = sessionIndex >= 0 ? invocation.args[sessionIndex + 1] : null;
    /** @type {string | undefined} */
    let sessionError;
    if (requestedSession && normalized.sessionId !== requestedSession) {
      sessionError = normalized.sessionId ? 'session-id-mismatch' : 'missing-session-id';
    }
    return /** @type {import('../../../scenarios/support/types.mjs').HostResult} */ ({
      status: 0,
      signal: null,
      stdout: redactForwardedSecrets(normalized.stdout, secrets),
      stderr: redactForwardedSecrets(capture.stderr, secrets),
      ...(sessionError ? { error: sessionError } : {}),
      captureKind: capture.kind,
      rawStdout: capture.stdout,
      malformedCount: normalized.malformedCount,
    });
  }
  if (capture.kind === 'transport-failure') {
    return {
      status: null,
      signal: capture.reason === 'canceled' ? 'SIGTERM' : null,
      stdout: '',
      stderr: '',
      error: `transport-failure:${capture.reason}`,
      captureKind: capture.kind,
    };
  }
  if (capture.reason === 'host-exit') {
    return {
      status: capture.exitCode,
      signal: null,
      stdout: redactForwardedSecrets(capture.stdout, secrets),
      stderr: redactForwardedSecrets(capture.stderr, secrets),
      error: 'evaluator-failure:host-exit',
      captureKind: capture.kind,
    };
  }
  return {
    status: null,
    signal: null,
    stdout: '',
    stderr: '',
    error: `evaluator-failure:${capture.reason}`,
    captureKind: capture.kind,
  };
}

/**
 * @param {HostObservationConfig} config
 * @param {OpenCodeHostState} state
 */
export function createHostObservation(config, state) {
  return {
    hostCommand: (
      /** @type {string | null} */ threadId,
      /** @type {boolean} */ persistent,
      /** @type {string[]} */ overrides = [],
    ) => hostCommand(config, state, threadId, persistent, overrides),
    // Session persistence is carried by the resumed `--session` id; OpenCode has
    // no separate ephemeral flag, so the planned `persistent` hint is implicit.
    runHostCommand: (/** @type {HostInvocation} */ invocation, /** @type {string} */ prompt) =>
      runHostCommand(config, state, invocation, prompt),
    // Session hooks consumed by the host-neutral turn engine. OpenCode exposes no
    // input-token usage, so forced-compaction instrumentation stays unavailable.
    parseHostThreadId: (/** @type {string} */ stdout) => {
      for (const event of sharedJsonEvents(stdout)) {
        if (event.type === 'thread.started' && typeof event.thread_id === 'string') {
          return event.thread_id;
        }
      }
      throw new Error('OpenCode initial turn did not emit a session id');
    },
    hostTurnDiagnostics: (
      /** @type {import('../../../scenarios/support/types.mjs').ScenarioTurn[]} */ turnResults,
    ) =>
      turnResults.map((turn) => {
        const result =
          /** @type {import('../../../scenarios/support/types.mjs').HostResult & { rawStdout?: string }} */ (
            turn.result
          );
        const raw = parseOpenCodeJsonl(result.rawStdout ?? result.stdout);
        return {
          turn: turn.label,
          events: sharedJsonEvents(result.stdout),
          malformed: raw.malformed,
          malformedCount: raw.malformedCount,
          malformedExceeded: raw.malformedExceeded,
        };
      }),
    evaluateTurnCompletion: evaluateOpenCodeTurnCompletion,
  };
}
