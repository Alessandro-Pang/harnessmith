import type { OpenCodeTurnEvidence } from '../opencode-normalize.js';

/** Structurally the shared `HostEventItem` shape (scenarios/support/types.mjs). */
export interface OpenCodeHostEventItem {
  type?: string;
  command?: string;
  aggregated_output?: string;
  exit_code?: number | null;
  status?: string;
  text?: string;
  target?: string;
  [key: string]: unknown;
}

/** Structurally the shared `HostEvent` shape (scenarios/support/types.mjs). */
export interface OpenCodeHostEvent {
  type?: string;
  item?: OpenCodeHostEventItem;
  thread_id?: string;
  error?: { message?: unknown };
  [key: string]: unknown;
}

export interface OpenCodeJsonlDiagnostics {
  events: Array<Record<string, unknown>>;
  malformed: Array<{ lineNumber: number; sha256: string }>;
  malformedCount: number;
  malformedExceeded: boolean;
}

export declare function parseOpenCodeJsonl(stdout: unknown): OpenCodeJsonlDiagnostics;

export declare function openCodeSharedEvents(rawEvents: Array<Record<string, unknown>>): {
  events: OpenCodeHostEvent[];
  sessionId: string | null;
};

export declare function normalizeOpenCodeStdout(stdout: string): {
  stdout: string;
  sessionId: string | null;
  evidence: OpenCodeTurnEvidence;
  malformed: Array<{ lineNumber: number; sha256: string }>;
  malformedCount: number;
  malformedExceeded: boolean;
};

export declare function sharedJsonEvents(stdout: unknown): OpenCodeHostEvent[];