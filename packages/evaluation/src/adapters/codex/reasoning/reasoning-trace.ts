import type { ReasoningCommandTrace } from '../../../reasoning/reasoning-types.js';

// The shared sanitizer/byte budget is identical for every Host: the observer
// and the independent scorer judge exactly the same persisted bytes.
export { boundTraceOutput } from '../../../reasoning/reasoning-trace-budget.js';

export function commandEvents(stdout: string): ReasoningCommandTrace {
  return stdout.split(/\r?\n/u).flatMap((line) => {
    try {
      const event = JSON.parse(line) as { type?: unknown; item?: Record<string, unknown> };
      const item = event.item;
      return event.type === 'item.completed' && item?.type === 'command_execution'
        ? [
            {
              command: String(item.command ?? ''),
              output: String(item.aggregated_output ?? ''),
              exitCode: typeof item.exit_code === 'number' ? item.exit_code : null,
              // Independent host-reported cwd, when present: the only proof
              // accepted for `$(pwd)` project normalization.
              ...(typeof item.cwd === 'string' ? { cwd: item.cwd } : {}),
            },
          ]
        : [];
    } catch {
      return [];
    }
  });
}

export function jsonObjects(text: string): Array<Record<string, unknown>> {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object') return [value as Record<string, unknown>];
  } catch {
    const first = text.indexOf('{');
    const last = text.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try {
        const value = JSON.parse(text.slice(first, last + 1));
        if (value && typeof value === 'object') return [value as Record<string, unknown>];
      } catch {
        // Continue with JSONL parsing below.
      }
    }
  }
  return text.split(/\r?\n/u).flatMap((line) => {
    try {
      const value = JSON.parse(line);
      return value && typeof value === 'object' ? [value as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });
}
