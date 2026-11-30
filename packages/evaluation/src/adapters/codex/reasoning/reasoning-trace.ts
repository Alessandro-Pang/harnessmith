import { createHash } from 'node:crypto';
import type { ReasoningCommandTrace } from '../../../reasoning/reasoning-types.js';

export function boundTraceOutput(input: string): string {
  const sanitized = String(input)
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/giu,
      '[REDACTED PRIVATE KEY]',
    )
    .replace(/(authorization\s*:\s*bearer\s+)[^\s"']+/giu, '$1[REDACTED]')
    .replace(
      /("(?:access[_-]?token|refresh[_-]?token|api[_-]?key|password|secret|cookie)"\s*:\s*")[^"]*(")/giu,
      '$1[REDACTED]$2',
    )
    .replace(
      /\b(?:token|secret|password|cookie|api[_-]?key)=[^\s&]+/giu,
      (value) => `${value.split('=')[0]}=[REDACTED]`,
    );
  if (Buffer.byteLength(sanitized) <= 8192) return sanitized;
  const hash = createHash('sha256').update(sanitized).digest('hex');
  return `${sanitized.slice(0, 7800)}\n[TRUNCATED sha256=${hash} bytes=${Buffer.byteLength(sanitized)}]`;
}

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
