import { join } from 'node:path';
import { createAdapter } from '../adapters/adapters.js';
import { KyrbisError } from '../shared/errors.js';
import { templateRoot } from '../shared/package-metadata.js';
import type { CliOptions, ExecuteContext } from '../shared/types.js';
import {
  type CodexHookPlan,
  installCodexHooks,
  restoreCodexHooks,
  uninstallCodexHooks,
} from './codex-hooks.js';

/**
 * Minimal CLI wiring for the managed Codex hook lifecycle. The Codex adapter
 * is reused read-only for its verified home path; the Host registry and every
 * other Adapter path stay untouched.
 */
export function executeCodexHook(options: CliOptions, context: ExecuteContext): number {
  const action = options.hookAction;
  if (!action || !['install', 'restore', 'uninstall'].includes(action)) {
    throw new KyrbisError(
      'CLI_USAGE',
      'codex-hook requires an action: install, restore, or uninstall',
      2,
    );
  }
  const scope = createAdapter('codex', { env: context.env, project: options.project });
  const runtimeEntry = join(templateRoot, 'bin', 'krx.mjs');
  const hookOptions = {
    dryRun: Boolean(options.dryRun),
    force: Boolean(options.force),
    runtimeEntry,
  };
  let plan: CodexHookPlan;
  if (action === 'install') plan = installCodexHooks(scope, hookOptions);
  else if (action === 'restore') plan = restoreCodexHooks(scope, hookOptions);
  else plan = uninstallCodexHooks(scope, hookOptions);
  if (options.json) context.io.log(JSON.stringify({ command: 'codex-hook', plan }));
  else {
    context.io.log(
      `${plan.dryRun ? 'preview' : plan.action} codex hooks: ${plan.target} (${plan.reasonCode})`,
    );
    context.io.log(`trust: ${plan.trust.state} — ${plan.trust.nextAction}`);
  }
  return 0;
}
