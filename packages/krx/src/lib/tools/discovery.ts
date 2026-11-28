import { dirname } from 'node:path';
import { whichCommandSync } from 'which-command';
import type { Runtime } from '../../types.js';
import { type ToolProbeEvidence, toolProbeMatches } from './catalog.js';
import { inventoryRecord, toolContext } from './context.js';
import { readHostEvidence, readProjectEvidence } from './evidence.js';
import type {
  ToolBaseOptions,
  ToolCandidate,
  ToolContext,
  ToolDependencies,
  ToolInventoryRecord,
  ToolRecordStatus,
} from './model.js';

const hostChannels = ['apiTools', 'applications', 'mcp', 'providers', 'skills'] as const;

function evidenceCommandResolver(runtime: Runtime, dependencies?: ToolDependencies) {
  const known = new Map<string, string | undefined>();
  return (command: string): string | undefined => {
    if (known.has(command)) return known.get(command);
    let result: string | undefined;
    if (dependencies?.resolveCommand)
      result = dependencies.resolveCommand(command, {
        cwd: dirname(process.execPath),
      });
    else {
      const path = runtime.env.PATH ?? runtime.env.Path;
      result = whichCommandSync(command, {
        cwd: dirname(process.execPath),
        ...(path === undefined ? {} : { path }),
      });
    }
    known.set(command, result);
    return result;
  };
}

function statusRecord(
  context: ToolContext,
  candidate: ToolCandidate,
  values: {
    scope: ToolInventoryRecord['scope'];
    source: ToolInventoryRecord['source'];
    status: ToolRecordStatus;
    invocation: ToolInventoryRecord['invocation'];
    checkedAt: string;
  },
): ToolInventoryRecord {
  return inventoryRecord(context, {
    id: candidate.id,
    kind: candidate.kind,
    capabilities: [],
    tier: candidate.tier,
    invocation: values.invocation,
    status: values.status,
    source: values.source,
    scope: values.scope,
    checkedAt: values.checkedAt,
  });
}

function commandObservation(
  runtime: Runtime,
  context: ToolContext,
  candidate: ToolCandidate,
  checkedAt: string,
  dependencies?: ToolDependencies,
): ToolInventoryRecord | undefined {
  if (!candidate.probe.commands) return undefined;
  const resolve = evidenceCommandResolver(runtime, dependencies);
  const commands = candidate.probe.commands.filter((command) => resolve(command) !== undefined);
  const probe = {
    commands: candidate.probe.commands,
    ...(candidate.probe.requiredCommands
      ? { requiredCommands: candidate.probe.requiredCommands }
      : {}),
  };
  const detected = toolProbeMatches(probe, { commands }, candidate.kind);
  return statusRecord(context, candidate, {
    scope: 'machine',
    source: 'path-scan',
    status: detected ? 'detected' : 'missing',
    invocation: { command: commands[0] ?? candidate.probe.commands[0] ?? candidate.id },
    checkedAt,
  });
}

function projectObservation(
  context: ToolContext,
  candidate: ToolCandidate,
  checkedAt: string,
): ToolInventoryRecord | undefined {
  if (!candidate.probe.manifests) return undefined;
  const evidence = readProjectEvidence(
    context.projectRoot,
    candidate.probe.manifests,
    candidate.probe.packages ?? candidate.probe.requiredPackages ?? [],
  );
  const detected = toolProbeMatches(candidate.probe, evidence, candidate.kind);
  const dependency = (candidate.probe.packages ?? candidate.probe.requiredPackages ?? []).find(
    (name) => evidence.packages.includes(name),
  );
  return statusRecord(context, candidate, {
    scope: 'project',
    source: 'project-manifest',
    status: detected ? 'detected' : 'missing',
    invocation: {
      package:
        dependency ??
        candidate.probe.packages?.[0] ??
        candidate.probe.requiredPackages?.[0] ??
        candidate.id,
    },
    checkedAt,
  });
}

function hostObservation(
  context: ToolContext,
  candidate: ToolCandidate,
  evidence: ToolProbeEvidence | undefined,
  checkedAt: string,
): ToolInventoryRecord | undefined {
  const probe = Object.fromEntries(
    hostChannels.flatMap((channel) =>
      candidate.probe[channel] ? [[channel, candidate.probe[channel]]] : [],
    ),
  );
  const aliases = hostChannels.flatMap((channel) => candidate.probe[channel] ?? []);
  if (aliases.length === 0) return undefined;
  const matched = aliases.filter((name) =>
    hostChannels.some((channel) => evidence?.[channel]?.includes(name)),
  );
  if (!evidence || !context.host) {
    return statusRecord(context, candidate, {
      scope: 'host',
      source: 'host-evidence',
      status: 'unknown',
      invocation: { advertisedName: aliases[0] ?? candidate.id },
      checkedAt,
    });
  }
  const matches = toolProbeMatches(probe, evidence, candidate.kind);
  const usableWithRuntime = toolProbeMatches(
    probe,
    { ...evidence, authorizedRuntime: true },
    candidate.kind,
  );
  return statusRecord(context, candidate, {
    scope: 'host',
    source: 'host-evidence',
    status: matches
      ? 'detected'
      : matched.length > 0 && usableWithRuntime && evidence.authorizedRuntime === false
        ? 'blocked'
        : 'missing',
    invocation: { advertisedName: matched[0] ?? aliases[0] ?? candidate.id },
    checkedAt,
  });
}

export function candidateAvailable(record: ToolInventoryRecord): boolean {
  return record.status === 'detected' || record.status === 'verified';
}

export function scanToolCandidate(
  runtime: Runtime,
  candidate: ToolCandidate,
  options: ToolBaseOptions & { capability?: string },
  dependencies?: ToolDependencies,
): ToolInventoryRecord[] {
  if (options.evidenceFile && !options.host) throw new Error('Host evidence requires --host');
  const context = toolContext(options.projectRoot, options.executionId, options.host);
  const checkedAt = dependencies?.now?.() ?? new Date().toISOString();
  const hostEvidence = readHostEvidence(options.evidenceFile);
  const capability = options.capability ?? '';
  const observations = [
    commandObservation(runtime, context, candidate, checkedAt, dependencies),
    projectObservation(context, candidate, checkedAt),
    hostObservation(context, candidate, hostEvidence, checkedAt),
  ].filter((entry): entry is ToolInventoryRecord => entry !== undefined);
  return observations.map((entry) => ({
    ...entry,
    capabilities: [capability],
  }));
}
