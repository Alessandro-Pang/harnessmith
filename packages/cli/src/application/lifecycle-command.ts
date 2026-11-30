import type { KyrbisCommand } from '../app/program.js';
import { uninstallWithSkills } from '../installation/install/installation-workflow.js';
import { restoreAll } from '../installation/lifecycle/lifecycle.js';
import { describeLifecycle } from '../installation/lifecycle/lifecycle-plan.js';
import {
  finishInteractive,
  printLifecyclePlans,
  printStatusExplanations,
  printStatuses,
} from '../presentation/ui.js';
import type { LifecycleCommand } from '../shared/lifecycle-types.js';
import type { Adapter, CliOptions, ExecuteContext } from '../shared/types.js';
import { explainStatus } from '../status/status-explanation.js';
import { inspectStatusAll, statusAll } from '../status/status-inspection.js';

function previewLifecycle(
  command: LifecycleCommand,
  adapters: Adapter[],
  options: CliOptions,
  context: ExecuteContext,
  interactive: boolean,
  installedPeers: () => Adapter[],
): number {
  const peers = installedPeers();
  const plans = adapters.map((adapter) =>
    describeLifecycle(command, adapter, options.force || false, peers),
  );
  printLifecyclePlans(plans, context.io, Boolean(options.json || !interactive));
  if (interactive) finishInteractive('Preview complete. No files were changed.', context.output);
  return 0;
}

export function executeLifecycle(
  command: Exclude<
    KyrbisCommand,
    | 'setup'
    | 'adopt'
    | 'diagnostics'
    | 'export'
    | 'import'
    | 'install'
    | 'capabilities'
    | 'codex-hook'
  >,
  adapters: Adapter[],
  options: CliOptions,
  context: ExecuteContext,
  interactive: boolean,
  installedPeers: () => Adapter[],
): number {
  if (command === 'status') {
    const inspections = options.explain ? inspectStatusAll(adapters) : [];
    const statuses = options.explain
      ? inspections.map(({ status }) => status)
      : statusAll(adapters);
    const explanations = inspections.map(explainStatus);
    if (options.explain && options.json) {
      explanations.forEach((explanation) => {
        context.io.log(JSON.stringify(explanation));
      });
    } else if (options.explain) {
      printStatusExplanations(explanations, context.io);
    } else if (options.json || !interactive) {
      statuses.forEach((status) => {
        context.io.log(JSON.stringify(status));
      });
    } else printStatuses(statuses, context.io);
    if (interactive) finishInteractive('Status check complete.', context.output);
    return statuses.every(
      (status) => status.installed && status.outputs.every((item) => item.status === 'managed'),
    )
      ? 0
      : 1;
  }
  if (options.dryRun) {
    return previewLifecycle(command, adapters, options, context, interactive, installedPeers);
  }
  const force = options.force === undefined ? {} : { force: options.force };
  const results =
    command === 'restore'
      ? restoreAll(adapters, { ...force, peers: installedPeers() })
      : uninstallWithSkills(adapters, force, context.env, installedPeers());
  for (const result of results) {
    if (options.json) context.io.log(JSON.stringify({ command, ...result }));
    else if (command === 'restore')
      context.io.log(`Restored ${result.adapter} to the previous installation state`);
    else context.io.log(`Uninstalled ${result.adapter} instruction files and installation record`);
  }
  if (interactive) {
    finishInteractive(
      command === 'restore' ? 'Previous installation restored.' : 'Kyrbis uninstalled.',
      context.output,
    );
  }
  return 0;
}
