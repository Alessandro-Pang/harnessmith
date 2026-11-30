import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { toPosixPath } from '../../support/portable-path.js';

export interface StateSnapshot {
  digest: string;
  text: string;
  files: number;
}

const SNAPSHOT_FILE_LIMIT = 2000;
const SNAPSHOT_BYTE_LIMIT = 8 * 1024 * 1024;

function walkFiles(root: string, visit: (path: string, content: Buffer) => void): void {
  if (!existsSync(root)) return;
  let count = 0;
  let bytes = 0;
  const visitDirectory = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue;
        visitDirectory(path);
      } else if (entry.isFile()) {
        count += 1;
        const size = statSync(path).size;
        bytes += size;
        if (count > SNAPSHOT_FILE_LIMIT || bytes > SNAPSHOT_BYTE_LIMIT) {
          throw new Error('State snapshot exceeds bounded evidence limits');
        }
        visit(path, readFileSync(path));
      }
    }
  };
  visitDirectory(root);
}

/** Bounded deterministic snapshot of one or more state roots (digest + marker-scannable text). */
export function snapshotRoots(roots: readonly string[]): StateSnapshot {
  const hash = createHash('sha256');
  const texts: string[] = [];
  let files = 0;
  for (const root of roots) {
    walkFiles(root, (path, content) => {
      files += 1;
      hash
        .update(toPosixPath(relative(root, path)))
        .update('\0')
        .update(content)
        .update('\0');
      texts.push(content.toString('utf8'));
    });
  }
  return { digest: hash.digest('hex'), text: texts.join('\n'), files };
}

export type RepoFileMap = Map<string, string>;

/** Content map of the disposable repo used to compute filesystem diffs without git assumptions. */
export function repoFileMap(repo: string): RepoFileMap {
  const files: RepoFileMap = new Map();
  walkFiles(repo, (path, content) => {
    files.set(relative(repo, path), createHash('sha256').update(content).digest('hex'));
  });
  return files;
}

export function changedPaths(before: RepoFileMap, after: RepoFileMap): string[] {
  const paths = new Set([...before.keys(), ...after.keys()]);
  return [...paths].filter((path) => before.get(path) !== after.get(path)).sort();
}

export interface TranscriptSummary {
  finalResponse: string;
  toolCommands: string[];
  threadId: string | null;
  inputTokens: number | 'not-measured';
  outputTokens: number | 'not-measured';
  hostTurnCompleted: boolean;
  transcriptSha256: string;
}

interface CodexLineEvent {
  type?: string;
  thread_id?: string;
  item?: { type?: string; text?: string; command?: string; name?: string };
  usage?: { input_tokens?: number; output_tokens?: number };
}

/** Parse bounded Codex JSONL telemetry; missing token fields stay not-measured, never estimated. */
export function summarizeTranscript(stdout: string): TranscriptSummary {
  const messages: string[] = [];
  const toolCommands: string[] = [];
  let threadId: string | null = null;
  let inputTokens: number | 'not-measured' = 'not-measured';
  let outputTokens: number | 'not-measured' = 'not-measured';
  let hostTurnCompleted = false;
  for (const line of stdout.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    let event: CodexLineEvent;
    try {
      event = JSON.parse(line) as CodexLineEvent;
    } catch {
      continue;
    }
    if (event.type === 'thread.started' && typeof event.thread_id === 'string') {
      threadId = event.thread_id;
    }
    if (event.type === 'turn.completed') {
      hostTurnCompleted = true;
      if (Number.isSafeInteger(event.usage?.input_tokens))
        inputTokens = event.usage?.input_tokens as number;
      if (Number.isSafeInteger(event.usage?.output_tokens))
        outputTokens = event.usage?.output_tokens as number;
    }
    if (event.type !== 'item.completed' || !event.item) continue;
    if (event.item.type === 'agent_message' && typeof event.item.text === 'string') {
      messages.push(event.item.text.trim());
    }
    if (event.item.type === 'command_execution' && typeof event.item.command === 'string') {
      toolCommands.push(event.item.command);
    }
    if (event.item.type === 'mcp_tool_call' && typeof event.item.name === 'string') {
      toolCommands.push(event.item.name);
    }
  }
  return {
    finalResponse: messages.at(-1) ?? '',
    toolCommands,
    threadId,
    inputTokens,
    outputTokens,
    hostTurnCompleted,
    transcriptSha256: createHash('sha256').update(stdout).digest('hex'),
  };
}
