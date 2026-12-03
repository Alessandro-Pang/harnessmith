/** Normalized OpenCode `run --format json` JSONL turn evidence. */

type OpenCodeToolKind = 'read' | 'write' | 'execute' | 'network' | 'other';

interface OpenCodeToolAction {
  sequence: number;
  tool: string;
  callID: string;
  kind: OpenCodeToolKind;
  target?: string;
  /**
   * Exact `part.state.input.path` reported by the host, when present. For
   * glob/grep this is the search root (distinct from the pattern `target`); the
   * reasoning isolation contract classifies it as a read target.
   */
  path?: string;
  /** Raw `part.state.status` reported by the host. */
  status: string;
  outcome: 'completed' | 'failed' | 'pending';
  /** Raw `part.state.metadata.exit` reported by the host for bash tools. */
  exit?: number;
  /** Raw `part.state.metadata.cwd` reported by the host, when present. */
  cwd?: string;
  resultText?: string;
  /** Host-reported partial-read window for a native `read`, when present. */
  offset?: number;
  limit?: number;
}

export interface OpenCodeTurnEvidence {
  sessionId?: string;
  model?: string;
  toolActions: OpenCodeToolAction[];
  assistantText: string[];
  completed: boolean;
  completionError?: string;
  malformedLines: number;
  errorMessages: string[];
}

type JsonRecord = Record<string, unknown>;

function record(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null;
}

function toolKind(tool: string): OpenCodeToolKind {
  if (['read', 'glob', 'grep', 'list'].includes(tool)) return 'read';
  if (['edit', 'write', 'patch'].includes(tool)) return 'write';
  if (tool === 'bash' || tool === 'shell') return 'execute';
  if (tool === 'webfetch') return 'network';
  return 'other';
}

function toolTarget(tool: string, input: JsonRecord): string | undefined {
  const value =
    tool === 'bash' || tool === 'shell'
      ? input.command
      : ['read', 'edit', 'write', 'patch'].includes(tool)
        ? (input.filePath ?? input.path)
        : tool === 'webfetch'
          ? input.url
          : (input.pattern ?? input.path);
  return typeof value === 'string' ? value.slice(0, 4096) : undefined;
}

function parseEvents(stdout: string): { events: JsonRecord[]; malformedLines: number } {
  let malformedLines = 0;
  const events: JsonRecord[] = [];
  for (const line of stdout.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    let parsed: JsonRecord | null = null;
    try {
      parsed = record(JSON.parse(line));
    } catch {
      parsed = null;
    }
    if (parsed) events.push(parsed);
    else malformedLines += 1;
  }
  return { events, malformedLines };
}

/**
 * Real OpenCode bash exit shape: `state.metadata.exit`, with the nested
 * `state.metadata.metadata.exit` fallback. Shared by every typed observation
 * (memory turns, behavior transcript, reasoning trace) so completion semantics
 * never fork per family.
 */
export function openCodeNestedExit(metadata: JsonRecord): number | undefined {
  const exitMetadata = record(metadata.metadata) ?? {};
  const rawExit = metadata.exit ?? exitMetadata.exit;
  return typeof rawExit === 'number' ? rawExit : undefined;
}

function collectToolAction(part: JsonRecord, sequence: number): OpenCodeToolAction {
  const state = record(part.state) ?? {};
  const input = record(state.input) ?? {};
  const metadata = record(state.metadata) ?? {};
  const tool = String(part.tool ?? 'unknown');
  const status = typeof state.status === 'string' ? state.status : 'unknown';
  const exit = openCodeNestedExit(metadata);
  const cwd = typeof metadata.cwd === 'string' ? metadata.cwd : undefined;
  const target = toolTarget(tool, input);
  const path = typeof input.path === 'string' ? input.path.slice(0, 4096) : undefined;
  const output = typeof state.output === 'string' ? state.output.slice(0, 64 * 1024) : undefined;
  const offset = tool === 'read' && typeof input.offset === 'number' ? input.offset : undefined;
  const limit = tool === 'read' && typeof input.limit === 'number' ? input.limit : undefined;
  return {
    sequence,
    tool,
    callID: String(part.callID ?? part.id ?? `call-${sequence}`),
    kind: toolKind(tool),
    ...(target !== undefined ? { target } : {}),
    ...(path !== undefined ? { path } : {}),
    status,
    outcome:
      status === 'completed'
        ? 'completed'
        : status === 'pending' || status === 'running'
          ? 'pending'
          : 'failed',
    ...(exit !== undefined ? { exit } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(output !== undefined ? { resultText: output } : {}),
    ...(offset !== undefined ? { offset } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
}

function applyEvent(event: JsonRecord, evidence: OpenCodeTurnEvidence): boolean {
  const part = record(event.part) ?? {};
  const sessionId = event.sessionID ?? part.sessionID;
  if (typeof sessionId === 'string') evidence.sessionId = sessionId;
  const model = event.model ?? part.model;
  if (typeof model === 'string') evidence.model = model;
  if (event.type === 'text' && typeof part.text === 'string')
    evidence.assistantText.push(part.text);
  if (event.type === 'tool_use')
    evidence.toolActions.push(collectToolAction(part, evidence.toolActions.length + 1));
  if (event.type === 'error') {
    // Real hosts emit `{type:'error',error:{type,message}}`; older/normalized
    // shapes carry `part.message`, `event.message`, or `data.message`.
    const message =
      part.message ?? event.message ?? record(event.error)?.message ?? record(event.data)?.message;
    evidence.errorMessages.push(typeof message === 'string' ? message : 'error');
  }
  return event.type === 'step_finish';
}

/** Parse one `opencode run --format json` capture into bounded evidence. */
export function normalizeOpenCodeTurn(stdout: string): OpenCodeTurnEvidence {
  const { events, malformedLines } = parseEvents(stdout);
  const evidence: OpenCodeTurnEvidence = {
    toolActions: [],
    assistantText: [],
    completed: false,
    malformedLines,
    errorMessages: [],
  };
  let finished = false;
  for (const event of events) finished = applyEvent(event, evidence) || finished;
  evidence.completed = finished && evidence.errorMessages.length === 0;
  if (!evidence.completed) {
    evidence.completionError =
      evidence.errorMessages.length > 0 ? 'error-event' : 'missing-step-finish';
  }
  return evidence;
}
