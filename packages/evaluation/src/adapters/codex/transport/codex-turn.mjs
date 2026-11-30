import { parseJsonlEvidence } from './codex-jsonl.mjs';

/**
 * @param {{ threadId?: string | null, model: string, repo: string, writable: boolean, additionalDirs?: string[], configOverrides?: string[], ephemeral?: boolean }} options
 */
export function buildCodexTurn({
  threadId,
  model,
  repo,
  writable,
  additionalDirs = [],
  configOverrides = [],
  ephemeral = false,
}) {
  if (threadId) {
    const resumeSandboxOverrides = writable
      ? [
          'sandbox_mode="workspace-write"',
          ...(additionalDirs.length > 0
            ? [`sandbox_workspace_write.writable_roots=${JSON.stringify(additionalDirs)}`]
            : []),
        ]
      : ['sandbox_mode="read-only"'];
    return [
      'exec',
      'resume',
      '--json',
      '--model',
      model,
      ...configOverrides.flatMap((value) => ['-c', value]),
      ...resumeSandboxOverrides.flatMap((value) => ['-c', value]),
      threadId,
      '-',
    ];
  }
  return [
    'exec',
    '--json',
    '--model',
    model,
    ...(ephemeral ? ['--ephemeral'] : []),
    ...(writable ? ['--approve-for-me'] : ['--sandbox', 'read-only']),
    ...additionalDirs.flatMap((path) => ['--add-dir', path]),
    '--cd',
    repo,
    '-',
  ];
}

/** @param {string} stdout */
export function parseCodexInputTokens(stdout) {
  const values = parseJsonlEvidence(stdout).events.flatMap((event) => {
    const value = event.type === 'turn.completed' ? event.usage?.input_tokens : undefined;
    return Number.isSafeInteger(value) && typeof value === 'number' && value > 0 ? [value] : [];
  });
  const value = values.at(-1);
  if (!value) throw new Error('Codex turn.completed did not include a positive input_tokens value');
  return value;
}

/** @param {string} stdout */
export function parseCodexThreadId(stdout) {
  for (const event of parseJsonlEvidence(stdout).events) {
    if (event.type === 'thread.started' && typeof event.thread_id === 'string') {
      return event.thread_id;
    }
  }
  throw new Error('Codex initial turn did not emit a thread.started event');
}
