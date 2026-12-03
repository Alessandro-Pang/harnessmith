import { selectSingleSuccessfulMemoryPayloadInvocation } from '../../../../memory/commands/memory-commands.mjs';
import { typedInputCaptureIsProven } from '../../../../memory/commands/memory-profile.mjs';

/**
 * @param {import('../../assertion-types.mjs').AssertionContext} context
 * @param {ReturnType<typeof import('../assessment/autopilot-snapshots.mjs').buildAutopilotSnapshots>} state
 */
export function buildAutopilotInputCapture(context, state) {
  const { memoryPayloadInvocations } = context;
  const { matchingInput, acceptance } = state;
  const captureInputInvocations = memoryPayloadInvocations.filter(
    (item) => item.turn === 'initial' && item.action === 'capture',
  );
  const captureInputInvocation = selectSingleSuccessfulMemoryPayloadInvocation(
    memoryPayloadInvocations,
    {
      turn: 'initial',
      action: 'capture',
      outputActions: [],
      allowUnobserved: true,
    },
  );
  // Schema 2 capture reports per-candidate outcomes rather than a single
  // action/kind result; the typed input must be written and resolve to the
  // indexed acceptance-note document.
  const output = captureInputInvocation?.output;
  const candidates = Array.isArray(output?.candidates) ? output.candidates : [];
  const writtenInput = candidates.find(
    (candidate) => candidate?.kind === 'input' && candidate?.outcome === 'written',
  );
  const matchingInputMemoryId = matchingInput?.reference?.split('/').pop() ?? null;
  const captureOutputCompatible = Boolean(
    (output == null && captureInputInvocation?.outputObserved === false) ||
      (writtenInput && matchingInputMemoryId && writtenInput.memoryId === matchingInputMemoryId),
  );
  const typedInputCaptureProven = typedInputCaptureIsProven({
    invocations: memoryPayloadInvocations,
    invocation: captureInputInvocation,
    acceptance,
    outputCompatible: captureOutputCompatible,
  });
  return { captureInputInvocations, typedInputCaptureProven };
}
