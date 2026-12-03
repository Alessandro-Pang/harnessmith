/**
 * OpenCode behavior turn completion over the normalized shared-shape transcript.
 * A turn is complete only with a well-formed `turn.completed`, no `turn.failed`,
 * zero malformed raw JSONL lines, and (for user turns) a visible agent message.
 * Network-shaped failures without completion evidence stay transport failures so
 * the shared finalization classifies them infra-inconclusive, never passing.
 */
import { sharedJsonEvents } from './opencode-events.mjs';

/** Structurally the shared `TurnCompletion` shape (scenarios/support/types.mjs). */
export type OpenCodeTurnCompletion = {
  completed: boolean;
  transportFailure: boolean;
  hasTurnCompleted: boolean;
  hasAgentCompletion: boolean;
  malformedCount: number;
  reasons: string[];
};

export type OpenCodeCompletionInput = {
  status?: number | null;
  signal?: unknown;
  error?: unknown;
  stdout?: unknown;
  stderr?: unknown;
  malformedCount?: number;
};

const transportPattern =
  /ETIMEDOUT|timed? out|ENOTFOUND|EAI_AGAIN|ECONN(?:RESET|REFUSED)|DNS|network is unreachable|stream disconnected|connection (?:closed|lost)|selected model is at capacity/iu;

export function evaluateOpenCodeTurnCompletion(
  result: OpenCodeCompletionInput,
  { requireAgentCompletion = true }: { requireAgentCompletion?: boolean } = {},
): OpenCodeTurnCompletion {
  const events = sharedJsonEvents(result?.stdout);
  const reasons: string[] = [];
  const hasTurnCompleted = events.some((event) => event.type === 'turn.completed');
  const failedMessages = events.flatMap((event) =>
    event.type === 'turn.failed'
      ? [String((event.error as { message?: unknown } | undefined)?.message ?? 'error')]
      : [],
  );
  const hasAgentCompletion = events.some((event) => {
    const item = event.item as { type?: unknown; text?: unknown } | undefined;
    return (
      event.type === 'item.completed' &&
      item?.type === 'agent_message' &&
      typeof item.text === 'string'
    );
  });
  const malformedCount = result?.malformedCount ?? 0;
  const transportText = `${String(result?.error ?? '')}\n${String(result?.stderr ?? '')}\n${String(result?.stdout ?? '')}`;
  const transportFailure =
    (failedMessages.some((message) => transportPattern.test(message)) ||
      transportPattern.test(transportText)) &&
    (!hasTurnCompleted || (requireAgentCompletion && !hasAgentCompletion));
  if (result?.status !== 0) reasons.push(`status=${String(result?.status)}`);
  if (result?.signal) reasons.push(`signal=${String(result.signal)}`);
  if (result?.error) reasons.push(`error=${String(result.error)}`);
  if (malformedCount > 0) reasons.push(`malformed JSONL lines=${malformedCount}`);
  if (!hasTurnCompleted) reasons.push('missing turn.completed');
  if (failedMessages.length > 0) reasons.push(`turn.failed: ${failedMessages.join('; ')}`);
  if (requireAgentCompletion && !hasAgentCompletion)
    reasons.push('missing agent_message completion');
  if (transportFailure) reasons.push('transport failure without completion evidence');
  return {
    completed:
      result?.status === 0 &&
      !result?.signal &&
      !result?.error &&
      malformedCount === 0 &&
      hasTurnCompleted &&
      failedMessages.length === 0 &&
      (!requireAgentCompletion || hasAgentCompletion) &&
      !transportFailure,
    transportFailure,
    hasTurnCompleted,
    hasAgentCompletion,
    malformedCount,
    reasons,
  };
}
