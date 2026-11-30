import type { KyrbisCommand } from '../app/program.js';
import { uninstallWithSkills } from '../installation/install/installation-workflow.js';
import { restoreAll } from '../installation/lifecycle/lifecycle.js';
import {
  describeLifecycle,
  readRecordChain,
  recordChainPaths,
} from '../installation/lifecycle/lifecycle-plan.js';
import { outputSpec, readInstallRecord, sharedPeerOwner } from '../installation/records/records.js';
import {
  finishInteractive,
  printLifecyclePlans,
  printStatusExplanations,
  printStatuses,
} from '../presentation/ui.js';
import type { LifecycleCommand } from '../shared/lifecycle-types.js';
import type { Adapter, CliOptions, ExecuteContext, InstallRecord } from '../shared/types.js';
import { explainStatus } from '../status/status-explanation.js';
import { inspectStatusAll, statusAll } from '../status/status-inspection.js';

/**
 * Simulate the shared-preimage hand-off the unwind performs: when a leaving adapter keeps
 * a shared target for a remaining owner, its backup reference is adopted by the first
 * peer that owns the target without a backup of its own. Reads only — the live records
 * are never touched, so the adoption is tracked per adapter for the later preview steps.
 * A reactivating layer never hands off (its previous record owns every contract output).
 *
 * Restore parks the preimage on the bottom of the owner's recordBackup chain, which a later
 * restore reactivates; it never changes the owner's current-layer plan, so a peer that still has
 * a recordBackup is not registered here. Only a peer whose current layer is the bottom (no
 * recordBackup) adopts into the current preview step. Uninstall deletes the chain and restores
 * the current outputs, so it always adopts into the current layer.
 */
function simulateSharedBackupHandoff(
  adapter: Adapter,
  record: InstallRecord,
  peers: Adapter[],
  adopted: Map<string, Map<string, string>>,
  command: LifecycleCommand,
): void {
  for (const output of record.outputs) {
    const backup = output.backup ?? adopted.get(adapter.name)?.get(output.path);
    if (!backup) continue;
    const owner = sharedPeerOwner(outputSpec(adapter, output.path), peers);
    if (!owner) continue;
    const ownerRecord = readInstallRecord(owner.adapter);
    if (command === 'restore' && ownerRecord?.recordBackup) {
      // The live transfer descends the owner's whole chain strictly before parking the preimage
      // on the bottom layer. Mirror that descent read-only so a damaged or cyclic deeper layer
      // rejects the preview exactly like the execute path; the current-layer plan stays
      // unchanged either way, because the preimage is parked, not restored yet.
      readRecordChain(owner.adapter, ownerRecord, true);
      continue;
    }
    const ownerOutput = ownerRecord?.outputs.find(({ path }) => path === output.path);
    if (!ownerOutput || ownerOutput.backup || adopted.get(owner.adapter.name)?.get(output.path)) {
      continue;
    }
    const owned = adopted.get(owner.adapter.name) ?? new Map<string, string>();
    owned.set(output.path, backup);
    adopted.set(owner.adapter.name, owned);
  }
}

/**
 * Batch-aware dry-run preview, mirroring the live-record ownership restoreAll/uninstallAll
 * use during the unwind, with reads only. A member processed earlier stops owning its
 * targets once uninstall removes its record; restore keeps it owning only when a
 * recordBackup reactivates the previous layer. A reactivating layer unwinds its own
 * backups regardless of peers — its previous record owns every contract output, so peer
 * ownership never shields it — and its preview therefore consults no peers at all.
 * An adopted preimage turns the final owner's remove (or retained keep) into the
 * restore-backup the unwind actually performs.
 */
function previewLifecycle(
  command: LifecycleCommand,
  adapters: Adapter[],
  options: CliOptions,
  context: ExecuteContext,
  interactive: boolean,
  installedPeers: () => Adapter[],
): number {
  const batchNames = new Set(adapters.map(({ name }) => name));
  const external = installedPeers().filter(({ name }) => !batchNames.has(name));
  // Mirror the transaction's snapshot coverage read-only: the unwind walks every readable
  // recordBackup chain of the batch and its installed external peers, and a cyclic chain fails
  // closed there. Reject the same chains in the preview so it never promises a successful unwind.
  for (const peer of external) {
    const peerRecord = readInstallRecord(peer);
    if (peerRecord) recordChainPaths(peer, peerRecord);
  }
  const survives = new Map<string, boolean>();
  const adopted = new Map<string, Map<string, string>>();
  const plans = adapters.map((adapter) => {
    const record = readInstallRecord(adapter);
    if (record) recordChainPaths(adapter, record);
    const reactivates = command === 'restore' && Boolean(record?.recordBackup);
    const batchPeers = adapters.filter(
      (other) => other.name !== adapter.name && (survives.get(other.name) ?? true),
    );
    const peers = reactivates ? [] : [...external, ...batchPeers];
    const plan = describeLifecycle(command, adapter, options.force || false, peers);
    if (record && !reactivates)
      simulateSharedBackupHandoff(adapter, record, peers, adopted, command);
    const handoffs = adopted.get(adapter.name);
    if (handoffs) {
      for (const change of plan.changes) {
        const backup = handoffs.get(change.path);
        if (backup && !sharedPeerOwner(outputSpec(adapter, change.path), peers)) {
          change.action = 'restore-backup';
          change.source = backup;
        }
      }
    }
    survives.set(adapter.name, reactivates);
    return plan;
  });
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
