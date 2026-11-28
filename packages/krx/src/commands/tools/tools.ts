import type {
  ToolBaseOptions,
  ToolDependencies,
  ToolListOptions,
  ToolQueryOptions,
  ToolRecordOptions,
  ToolReport,
  ToolWriteOptions,
} from '../../lib/tools/model.js';
import {
  checkToolReport,
  listToolReport,
  recordToolReport,
  refreshToolReport,
  selectToolReport,
} from '../../lib/tools/operations.js';
import type { Io, Runtime } from '../../types.js';

export type {
  ToolBaseOptions,
  ToolDependencies,
  ToolListOptions,
  ToolQueryOptions,
  ToolRecordOptions,
  ToolReport,
  ToolWriteOptions,
} from '../../lib/tools/model.js';

export function listTools(
  runtime: Runtime,
  options: ToolListOptions,
  io: Io,
  _dependencies?: ToolDependencies,
): ToolReport {
  const candidates = listToolReport(runtime, options, options.all === true).slice(
    0,
    options.limit ?? 20,
  );
  const report = { version: 1 as const, action: 'list', count: candidates.length, candidates };
  io.log(
    options.json
      ? JSON.stringify(report, null, 2)
      : candidates.map((entry) => `${entry.id} ${entry.status} ${entry.scope}`).join('\n'),
  );
  return report;
}

export function selectTool(
  runtime: Runtime,
  options: ToolQueryOptions,
  io: Io,
  _dependencies?: ToolDependencies,
): ToolReport {
  return selectToolReport(runtime, options, io);
}

export function checkTools(
  runtime: Runtime,
  options: ToolBaseOptions & Partial<ToolQueryOptions>,
  io: Io,
  dependencies?: ToolDependencies,
): ToolReport {
  return checkToolReport(runtime, options, io, dependencies);
}

export function refreshTools(
  runtime: Runtime,
  options: ToolWriteOptions & Partial<ToolQueryOptions>,
  io: Io,
  dependencies?: ToolDependencies,
): ToolReport {
  return refreshToolReport(runtime, options, io, dependencies);
}

export function recordTool(runtime: Runtime, options: ToolRecordOptions, io: Io): ToolReport {
  const report = recordToolReport(runtime, options);
  io.log(options.json ? JSON.stringify(report, null, 2) : `${options.status} ${options.id}`);
  return report;
}
