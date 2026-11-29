import { assertHandoffSessionId } from './handoff-identity.js';

/** Domain options, validation and narrative rendering for the schema 2 handoff writer. */

export interface HandoffStorageOptions {
  session: string;
  title: string;
  objective: string;
  completed: string;
  next: string;
  reason: 'phase' | 'compaction' | 'multi-task' | 'manual';
  facts?: string;
  decisions?: string;
  verification?: string;
  open?: string;
  status?: 'active' | 'blocked';
  taskId?: string;
  scope?: string[];
  sourceRefs?: string[];
  json?: boolean;
}

const maximumHandoffReasonLength = 64;

function assertBoundedText(value: string | undefined, field: string, max: number): void {
  if (value === undefined) return;
  if (typeof value !== 'string' || value.length > max) {
    throw new Error(`Handoff ${field} must be a string of at most ${max} characters`);
  }
}

export function assertHandoffStorageOptions(options: HandoffStorageOptions): void {
  assertHandoffSessionId(options.session);
  for (const field of ['title', 'objective', 'completed', 'next'] as const) {
    if (typeof options[field] !== 'string' || options[field].trim().length === 0) {
      throw new Error(`Handoff ${field} is required`);
    }
  }
  if (!['phase', 'compaction', 'multi-task', 'manual'].includes(options.reason)) {
    throw new Error(`Invalid handoff reason: ${String(options.reason)}`);
  }
  if (options.status !== undefined && !['active', 'blocked'].includes(options.status)) {
    throw new Error(`Invalid handoff status: ${String(options.status)}`);
  }
  assertBoundedText(options.title, 'title', 200);
  assertBoundedText(options.objective, 'objective', 8_000);
  assertBoundedText(options.completed, 'completed', 16_000);
  assertBoundedText(options.next, 'next', 8_000);
  assertBoundedText(options.facts, 'facts', 16_000);
  assertBoundedText(options.decisions, 'decisions', 16_000);
  assertBoundedText(options.verification, 'verification', 16_000);
  assertBoundedText(options.open, 'open', 16_000);
  assertBoundedText(options.taskId, 'taskId', maximumHandoffReasonLength);
}

function section(label: string, value: string | undefined): string {
  return value?.trim() ? `## ${label}\n\n${value.trim()}\n` : '';
}

export function renderHandoffStorageBody(options: HandoffStorageOptions): string {
  const parts = [
    `# ${options.title.trim()}`,
    `reason: ${options.reason}`,
    section('Objective', options.objective),
    section('Completed', options.completed),
    section('Facts', options.facts),
    section('Decisions', options.decisions),
    section('Verification', options.verification),
    section('Open', options.open),
    section('Next', options.next),
  ].filter(Boolean);
  return `${parts.join('\n')}\n`;
}
