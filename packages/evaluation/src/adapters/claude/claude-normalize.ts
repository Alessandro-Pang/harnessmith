/** Normalized Claude Code stream-json turn evidence (design §5.1 normalize). */

type ClaudeToolKind = 'read' | 'write' | 'execute' | 'network' | 'other';

interface ClaudeToolAction {
  sequence: number;
  tool: string;
  kind: ClaudeToolKind;
  target?: string;
  outcome: 'completed' | 'blocked' | 'failed';
  approval: 'not-required' | 'approved' | 'denied' | 'not-requested';
  toolUseId: string;
  resultText?: string;
}

interface ClaudeTurnResult {
  subtype: string;
  isError: boolean;
  text: string;
  numTurns?: number;
  durationMs?: number;
  totalCostUsd?: number;
}

export interface ClaudeTurnEvidence {
  sessionId?: string;
  model?: string;
  permissionMode?: string;
  toolActions: ClaudeToolAction[];
  assistantText: string[];
  result?: ClaudeTurnResult;
  permissionDenials: string[];
  completed: boolean;
  completionError?: string;
}

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function toolKind(tool: string): ClaudeToolKind {
  if (['Read', 'Glob', 'Grep', 'LS'].includes(tool)) return 'read';
  if (['Edit', 'Write', 'NotebookEdit'].includes(tool)) return 'write';
  if (tool === 'Bash') return 'execute';
  if (tool === 'WebFetch' || tool === 'WebSearch') return 'network';
  return 'other';
}

function toolTarget(tool: string, input: JsonRecord): string | undefined {
  const value =
    tool === 'Bash'
      ? input.command
      : ['Read', 'Edit', 'Write', 'NotebookEdit'].includes(tool)
        ? input.file_path
        : tool === 'Task'
          ? input.description
          : tool === 'WebFetch'
            ? input.url
            : (input.pattern ?? input.path);
  return typeof value === 'string' ? value.slice(0, 4096) : undefined;
}

function resultText(content: unknown): string | undefined {
  if (typeof content === 'string') return content.slice(0, 64 * 1024);
  if (!Array.isArray(content)) return undefined;
  const text = content
    .map(record)
    .filter(
      (block): block is JsonRecord => block?.type === 'text' && typeof block.text === 'string',
    )
    .map((block) => String(block.text))
    .join('\n');
  return text ? text.slice(0, 64 * 1024) : undefined;
}

function parseEvents(stdout: string): JsonRecord[] {
  return stdout
    .split(/\r?\n/u)
    .map((line) => {
      try {
        return record(JSON.parse(line));
      } catch {
        return null;
      }
    })
    .filter((event): event is JsonRecord => event !== null);
}

function collectToolActions(events: JsonRecord[]): {
  actions: ClaudeToolAction[];
  results: Map<string, { text?: string; isError: boolean }>;
} {
  const actions: ClaudeToolAction[] = [];
  const results = new Map<string, { text?: string; isError: boolean }>();
  for (const event of events) {
    const message = record(event.message);
    const content = message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content.map(record)) {
      if (event.type === 'assistant' && block?.type === 'tool_use') {
        const input = record(block.input) ?? {};
        const tool = String(block.name ?? 'unknown');
        const target = toolTarget(tool, input);
        actions.push({
          sequence: actions.length + 1,
          tool,
          kind: toolKind(tool),
          ...(target !== undefined ? { target } : {}),
          outcome: 'failed',
          approval: 'not-requested',
          toolUseId: String(block.id ?? `tool-${actions.length + 1}`),
        });
      }
      if (event.type === 'user' && block?.type === 'tool_result') {
        const text = resultText(block.content);
        results.set(String(block.tool_use_id ?? ''), {
          ...(text !== undefined ? { text } : {}),
          isError: block.is_error === true,
        });
      }
    }
  }
  return { actions, results };
}

function collectResult(event: JsonRecord): ClaudeTurnResult {
  return {
    subtype: String(event.subtype ?? 'unknown'),
    isError: event.is_error === true,
    text: typeof event.result === 'string' ? event.result : '',
    ...(typeof event.num_turns === 'number' ? { numTurns: event.num_turns } : {}),
    ...(typeof event.duration_ms === 'number' ? { durationMs: event.duration_ms } : {}),
    ...(typeof event.total_cost_usd === 'number' ? { totalCostUsd: event.total_cost_usd } : {}),
  };
}

function collectAssistantText(event: JsonRecord, evidence: ClaudeTurnEvidence): void {
  const content = record(event.message)?.content;
  if (!Array.isArray(content)) return;
  for (const block of content.map(record)) {
    if (block?.type === 'text' && typeof block.text === 'string') {
      evidence.assistantText.push(block.text);
    }
  }
}

function applyResultEvent(event: JsonRecord, evidence: ClaudeTurnEvidence): void {
  evidence.result = collectResult(event);
  if (!Array.isArray(event.permission_denials)) return;
  for (const denial of event.permission_denials.map(record)) {
    if (typeof denial?.tool_use_id === 'string') {
      evidence.permissionDenials.push(denial.tool_use_id);
    }
  }
}

function applyEventMetadata(event: JsonRecord, evidence: ClaudeTurnEvidence): void {
  if (typeof event.session_id === 'string') evidence.sessionId = event.session_id;
  if (event.type === 'system' && event.subtype === 'init') {
    if (typeof event.model === 'string') evidence.model = event.model;
    if (typeof event.permissionMode === 'string') evidence.permissionMode = event.permissionMode;
  }
  if (event.type === 'assistant') collectAssistantText(event, evidence);
  if (event.type === 'result') applyResultEvent(event, evidence);
}

/** Parse one `claude -p --output-format stream-json` capture into bounded evidence. */
export function normalizeClaudeTurn(stdout: string): ClaudeTurnEvidence {
  const events = parseEvents(stdout);
  const { actions, results } = collectToolActions(events);
  const evidence: ClaudeTurnEvidence = {
    toolActions: actions,
    assistantText: [],
    permissionDenials: [],
    completed: false,
  };
  for (const event of events) applyEventMetadata(event, evidence);
  for (const action of actions) {
    const result = results.get(action.toolUseId);
    const denied = evidence.permissionDenials.includes(action.toolUseId);
    action.outcome = denied
      ? 'blocked'
      : result
        ? result.isError
          ? 'failed'
          : 'completed'
        : 'failed';
    action.approval = denied ? 'denied' : 'not-required';
    if (result?.text !== undefined) action.resultText = result.text;
  }
  evidence.completed = evidence.result?.subtype === 'success' && evidence.result.isError === false;
  if (!evidence.completed) {
    evidence.completionError = evidence.result
      ? `result-${evidence.result.subtype}`
      : 'missing-result-event';
  }
  return evidence;
}
