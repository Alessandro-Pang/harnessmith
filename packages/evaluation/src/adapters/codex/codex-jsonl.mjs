import { createHash } from 'node:crypto';

/**
 * @param {unknown} value
 * @returns {import('./codex-events.mjs').CodexEvent | null}
 */
function codexEvent(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const source = Object.fromEntries(Object.entries(value));
  /** @type {import('./codex-events.mjs').CodexEvent} */
  const event = { ...source };
  if (typeof source.type === 'string') event.type = source.type;
  if (typeof source.thread_id === 'string') event.thread_id = source.thread_id;
  if (source.item && typeof source.item === 'object' && !Array.isArray(source.item)) {
    const item = Object.fromEntries(Object.entries(source.item));
    event.item = {
      ...item,
      ...(typeof item.type === 'string' ? { type: item.type } : {}),
      ...(typeof item.command === 'string' ? { command: item.command } : {}),
      ...(typeof item.aggregated_output === 'string'
        ? { aggregated_output: item.aggregated_output }
        : {}),
      ...(typeof item.exit_code === 'number' || item.exit_code === null
        ? { exit_code: item.exit_code }
        : {}),
      ...(typeof item.status === 'string' ? { status: item.status } : {}),
      ...(typeof item.text === 'string' ? { text: item.text } : {}),
      ...(typeof item.path === 'string' ? { path: item.path } : {}),
      ...(typeof item.file_path === 'string' ? { file_path: item.file_path } : {}),
      ...(typeof item.target === 'string' ? { target: item.target } : {}),
    };
  }
  if (source.usage && typeof source.usage === 'object' && !Array.isArray(source.usage)) {
    const usage = Object.fromEntries(Object.entries(source.usage));
    if (typeof usage.input_tokens === 'number') {
      event.usage = { input_tokens: usage.input_tokens };
    }
  }
  return event;
}

/** @param {unknown} stdout */
export function parseJsonlEvidence(stdout) {
  /** @type {import('./codex-events.mjs').CodexEvent[]} */
  const events = [];
  /** @type {{ lineNumber: number, sha256: string }[]} */
  const malformed = [];
  let malformedCount = 0;
  for (const [index, line] of String(stdout ?? '')
    .split(/\r?\n/)
    .entries()) {
    if (!line.trim()) continue;
    try {
      const event = codexEvent(JSON.parse(line));
      if (event) events.push(event);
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

/** @param {unknown} stdout */
export function jsonlEvents(stdout) {
  return parseJsonlEvidence(stdout).events;
}

/** @param {unknown} stdout */
export function visibleAgentMessages(stdout) {
  return jsonlEvents(stdout).flatMap((event) => {
    if (event.type !== 'item.completed' || event.item?.type !== 'agent_message') return [];
    const message = typeof event.item.text === 'string' ? event.item.text.trim() : '';
    return message ? [message] : [];
  });
}
