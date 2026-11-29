import { applyForget } from '../../lib/backup/forget/forget-apply.js';
import { planForget } from '../../lib/backup/forget/forget-plan.js';
import type { Io, Runtime } from '../../types.js';

function print(io: Io, json: boolean, value: unknown, text: string): void {
  io.log(json ? JSON.stringify(value) : text);
}

function parseList(value: string | undefined): string[] {
  if (!value) return [];
  return [
    ...new Set(
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

export function backupForgetPlanCommand(
  runtime: Runtime,
  {
    project,
    memoryId,
    profileKey,
    json = false,
  }: {
    project?: string;
    memoryId?: string;
    profileKey?: string;
    json?: boolean;
  },
  io: Io,
): void {
  const memoryIds = parseList(memoryId);
  const profileKeys = parseList(profileKey);
  if (memoryIds.length === 0 && profileKeys.length === 0) {
    throw new Error('Forget plan requires --memory-id <id> or --profile-key <key>');
  }
  const plan = planForget(runtime, project, { memoryIds, profileKeys });
  print(io, json, plan, `Forget proposal: ${plan.proposalId}`);
}

export function backupForgetApplyCommand(
  runtime: Runtime,
  {
    project,
    memoryId,
    profileKey,
    proposal,
    yes = false,
    json = false,
  }: {
    project?: string;
    memoryId?: string;
    profileKey?: string;
    proposal?: string;
    yes?: boolean;
    json?: boolean;
  },
  io: Io,
): void {
  if (!proposal || !yes) {
    throw new Error('Forget apply requires both --proposal <id> and --yes');
  }
  const memoryIds = parseList(memoryId);
  const profileKeys = parseList(profileKey);
  if (memoryIds.length === 0 && profileKeys.length === 0) {
    throw new Error('Forget apply requires --memory-id <id> or --profile-key <key>');
  }
  const result = applyForget({
    runtime,
    ...(project ? { projectRoot: project } : {}),
    request: { memoryIds, profileKeys },
    proposalId: proposal,
  });
  print(
    io,
    json,
    result,
    `Forgot ${result.forgottenKeys.length} targets; ${result.tombstones} tombstones retained`,
  );
}
