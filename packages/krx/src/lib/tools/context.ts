import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import type { ToolContext, ToolInventoryRecord } from './model.js';

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$/;

export function assertToolIdentifier(value: string, subject: string): string {
  if (!identifierPattern.test(value)) throw new Error(`${subject} must be a safe identifier`);
  return value;
}

export function projectToolId(projectRoot: string): string {
  return createHash('sha256').update(resolve(projectRoot)).digest('hex').slice(0, 16);
}

export function toolContext(
  projectRoot: string,
  executionId = 'local',
  host?: string,
): ToolContext {
  const root = resolve(projectRoot);
  return {
    projectRoot: root,
    projectId: projectToolId(root),
    executionId: assertToolIdentifier(executionId, 'Tool executionId'),
    os: process.platform,
    ...(host === undefined ? {} : { host: assertToolIdentifier(host, 'Tool host') }),
  };
}

const machineScopeKey = (context: ToolContext): string => context.executionId;
const projectScopeKey = (context: ToolContext): string =>
  `${context.executionId}:${context.projectId}`;
const hostScopeKey = (context: ToolContext): string =>
  `${context.executionId}:${context.host ?? ''}:${context.projectId}`;

export function inventoryRecord(
  context: ToolContext,
  values: Omit<
    ToolInventoryRecord,
    'scopeKey' | 'executionId' | 'os' | 'checkedAt' | 'projectId' | 'host'
  > & { checkedAt: string },
): ToolInventoryRecord {
  return {
    ...values,
    scopeKey:
      values.scope === 'machine'
        ? machineScopeKey(context)
        : values.scope === 'project'
          ? projectScopeKey(context)
          : hostScopeKey(context),
    executionId: context.executionId,
    os: context.os,
    checkedAt: values.checkedAt,
    ...(values.scope === 'machine' ? {} : { projectId: context.projectId }),
    ...(values.scope === 'host' ? { host: context.host } : {}),
  };
}
