/**
 * OpenCode reasoning trace observation utilities. The shared sanitizer/byte
 * budget lives in `src/reasoning/reasoning-trace-budget` so both Hosts persist
 * and judge exactly the same bounded bytes; only the wire-format observation
 * is adapter-side. Strict command/report parsing lives in
 * `reasoning-commands.mjs`.
 */
export { boundTraceOutput } from '../../../reasoning/reasoning-trace-budget.js';
