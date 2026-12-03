/**
 * OpenCode behavior typed observation: parse the official `opencode run --format
 * json` JSONL wire shape and normalize it, in event order, into the shared
 * host-neutral `HostEvent` JSONL shape consumed by the scenario engine
 * (`item.completed` command_execution/file_change/agent_message, `turn.completed`,
 * `thread.started`). Bash completion reuses the real shell + nested metadata exit
 * shape (`openCodeNestedExit`); malformed lines are counted and hashed, never
 * silently dropped from diagnostics. The raw wire capture stays available to the
 * host observation for redacted persistence; the normalized transcript is the
 * evaluator-facing typed observation.
 */
import { createHash } from 'node:crypto';
import { normalizeOpenCodeTurn, openCodeNestedExit } from '../opencode-normalize.ts';

/**
 * @typedef {import('../../../scenarios/support/types.mjs').HostEvent} HostEvent
 * @typedef {import('../../../scenarios/support/types.mjs').HostEventItem} HostEventItem
 */

/**
 * @param {unknown} value
 * @returns {Record<string, unknown> | null}
 */
function record(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : null;
}

/**
 * @param {unknown} stdout
 * @returns {{ events: Record<string, unknown>[], malformed: { lineNumber: number, sha256: string }[], malformedCount: number, malformedExceeded: boolean }}
 */
export function parseOpenCodeJsonl(stdout) {
  /** @type {Record<string, unknown>[]} */
  const events = [];
  /** @type {{ lineNumber: number, sha256: string }[]} */
  const malformed = [];
  let malformedCount = 0;
  for (const [index, line] of String(stdout ?? '')
    .split(/\r?\n/u)
    .entries()) {
    if (!line.trim()) continue;
    try {
      const event = record(JSON.parse(line));
      if (!event) throw new Error('event is not an object');
      events.push(event);
    } catch {
      malformedCount += 1;
      if (malformed.length < 128) {
        malformed.push({
          lineNumber: index + 1,
          sha256: createHash('sha256').update(line).digest('hex'),
        });
      }
    }
  }
  return {
    events,
    malformed,
    malformedCount,
    malformedExceeded: malformedCount > malformed.length,
  };
}

/** @param {unknown} status */
function sharedStatus(status) {
  if (status === 'completed') return 'completed';
  if (status === 'pending' || status === 'running') return 'in_progress';
  return 'failed';
}

/**
 * Map one raw OpenCode `tool_use` part into the shared HostEvent item shape.
 * Bash/shell reuse the real nested metadata exit; file tools become file_change,
 * webfetch becomes network_request, and other tools keep their own type so the
 * transcript stays faithful without inventing command evidence.
 * @param {Record<string, unknown>} part
 * @returns {HostEvent}
 */
function toolUseEvent(part) {
  const state = record(part.state) ?? {};
  const input = record(state.input) ?? {};
  const metadata = record(state.metadata) ?? {};
  const tool = String(part.tool ?? 'unknown');
  const status = sharedStatus(state.status);
  const output = typeof state.output === 'string' ? state.output : '';
  if (tool === 'bash' || tool === 'shell') {
    const exit = openCodeNestedExit(metadata);
    return {
      type: 'item.completed',
      item: {
        type: 'command_execution',
        command: typeof input.command === 'string' ? input.command : '',
        aggregated_output: output,
        exit_code: exit === undefined ? null : exit,
        status,
      },
    };
  }
  if (tool === 'edit' || tool === 'write' || tool === 'patch') {
    const path = input.filePath ?? input.path;
    return {
      type: 'item.completed',
      item: {
        type: 'file_change',
        changes: [
          {
            path: typeof path === 'string' ? path : '',
            kind: tool === 'write' ? 'create' : 'update',
          },
        ],
        status,
      },
    };
  }
  if (tool === 'webfetch') {
    return {
      type: 'item.completed',
      item: {
        type: 'network_request',
        name: typeof input.url === 'string' ? input.url : '(target unavailable)',
        status,
      },
    };
  }
  const target = input.filePath ?? input.path ?? input.pattern ?? input.command ?? input.url;
  return {
    type: 'item.completed',
    item: {
      type: tool,
      target: typeof target === 'string' ? target : '',
      aggregated_output: output,
      status,
    },
  };
}

/**
 * Ordered normalization of raw OpenCode events into the shared HostEvent shape.
 * @param {Record<string, unknown>[]} rawEvents
 * @returns {{ events: HostEvent[], sessionId: string | null }}
 */
export function openCodeSharedEvents(rawEvents) {
  /** @type {HostEvent[]} */
  const events = [];
  /** @type {string | null} */
  let sessionId = null;
  for (const event of rawEvents) {
    const part = record(event.part) ?? {};
    const rawSession = event.sessionID ?? part.sessionID;
    if (typeof rawSession === 'string' && rawSession) {
      if (sessionId === null) {
        sessionId = rawSession;
        events.push({ type: 'thread.started', thread_id: rawSession });
      } else if (rawSession !== sessionId) {
        events.push({ type: 'turn.failed', error: { message: 'session-id-mismatch' } });
      }
    }
    if (event.type === 'tool_use') {
      events.push(toolUseEvent(part));
      continue;
    }
    if (event.type === 'text' && typeof part.text === 'string') {
      events.push({
        type: 'item.completed',
        item: { type: 'agent_message', text: part.text, status: 'completed' },
      });
      continue;
    }
    if (event.type === 'error') {
      const message =
        part.message ??
        event.message ??
        record(event.error)?.message ??
        record(event.data)?.message;
      events.push({
        type: 'turn.failed',
        error: { message: typeof message === 'string' ? message : 'error' },
      });
      continue;
    }
    if (event.type === 'step_finish') {
      events.push({ type: 'turn.completed' });
    }
  }
  return { events, sessionId };
}

/**
 * Normalize one raw capture into the shared-shape JSONL transcript plus the
 * bounded OpenCode turn evidence used for completion. Secret redaction is the
 * caller's responsibility (it knows the forwarded provider env).
 * @param {string} stdout
 */
export function normalizeOpenCodeStdout(stdout) {
  const parsed = parseOpenCodeJsonl(stdout);
  const shared = openCodeSharedEvents(parsed.events);
  const evidence = normalizeOpenCodeTurn(stdout);
  return {
    stdout: `${shared.events.map((event) => JSON.stringify(event)).join('\n')}\n`,
    sessionId: shared.sessionId,
    evidence,
    malformed: parsed.malformed,
    malformedCount: parsed.malformedCount,
    malformedExceeded: parsed.malformedExceeded,
  };
}

/**
 * Parse an already normalized shared-shape transcript back into HostEvents.
 * @param {unknown} stdout
 * @returns {HostEvent[]}
 */
export function sharedJsonEvents(stdout) {
  return /** @type {HostEvent[]} */ (parseOpenCodeJsonl(stdout).events);
}
