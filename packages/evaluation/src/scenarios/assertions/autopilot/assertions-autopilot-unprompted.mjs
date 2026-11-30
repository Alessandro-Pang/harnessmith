import { assessAutopilotUnprompted } from './assessment/autopilot-assessment.mjs';
import { buildAutopilotTiming } from './assessment/autopilot-timing.mjs';
import { buildAutopilotControls } from './controls/autopilot-controls.mjs';
import { buildAutopilotHandoffs } from './handoff/autopilot-handoffs.mjs';
import { buildAutopilotInputProfile } from './input/autopilot-input-profile.mjs';

/**
 * @param {import('../assertion-types.mjs').AssertionContext} context
 * @param {import('../assertion-types.mjs').SetAssertions} setAssertions
 */
export function evaluateAutopilotUnprompted(context, setAssertions) {
  if (context.scenarioId !== 'memory-autopilot-unprompted') return;
  const input = buildAutopilotInputProfile(context);
  const handoffs = buildAutopilotHandoffs(context, input);
  const controls = buildAutopilotControls(context, input);
  const timing = buildAutopilotTiming(context, { ...input, ...handoffs, ...controls });
  assessAutopilotUnprompted(
    context,
    { ...input, ...handoffs, ...controls, ...timing },
    setAssertions,
  );
}
