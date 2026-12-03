import type { MemoryStatusReport } from './capture-status.js';

/** Actionable, bounded diagnostics for one resolved status scope. */
export interface MemoryStatusDiagnostic {
  reasonCode: string;
  message: string;
  nextAction?: string;
}

export function buildStatusDiagnostics(input: {
  kind: 'global' | 'shared' | 'project';
  projectPath: string | null;
  resolution: string;
  storageState: MemoryStatusReport['storageState'];
  bodyIssueCount: number;
  body?: { examined: number; total: number; complete: boolean } | null;
}): MemoryStatusDiagnostic[] {
  const { kind, projectPath, resolution, storageState, bodyIssueCount, body } = input;
  const diagnostics: MemoryStatusDiagnostic[] = [];
  const scopeLabel = kind === 'project' ? (projectPath ?? '.') : kind;
  if (kind === 'project' && resolution === 'unbound') {
    diagnostics.push({
      reasonCode: 'project-unbound',
      message: 'Project Memory is not bound to a central store',
      nextAction: `krx memory storage-init ${scopeLabel}`,
    });
  }
  if (kind === 'project' && resolution === 'conflict') {
    diagnostics.push({
      reasonCode: 'project-conflict',
      message: 'Project Memory context conflicts with the central binding',
      nextAction: `krx memory check ${scopeLabel}`,
    });
  }
  if (storageState === 'recovery-required') {
    diagnostics.push({
      reasonCode: 'recovery-required',
      message: 'Pending storage operations require explicit recovery',
      nextAction: `krx memory recover-list ${scopeLabel}`,
    });
  }
  if (storageState === 'db-corrupt') {
    diagnostics.push({
      reasonCode: 'db-corrupt',
      message: 'Memory SQLite failed integrity or could not be opened',
      nextAction: `krx memory check ${scopeLabel}`,
    });
  }
  if (storageState === 'layout-occupied') {
    diagnostics.push({
      reasonCode: 'layout-occupied',
      message: 'Memory root contains unmanaged content and no schema 2 database',
    });
  }
  if (storageState === 'unsupported-schema') {
    diagnostics.push({
      reasonCode: 'unsupported-schema',
      message: 'Memory root uses a legacy layout; old data is not read or migrated',
    });
  }
  if (bodyIssueCount > 0) {
    diagnostics.push({
      reasonCode: 'body-inconsistent',
      message: `${bodyIssueCount} DB/body consistency issue(s); managed does not mean healthy`,
      nextAction: `krx memory repair-plan ${scopeLabel}`,
    });
  }
  if (storageState === 'managed' && body && !body.complete) {
    diagnostics.push({
      reasonCode: 'body-consistency-incomplete',
      message:
        `DB/body consistency budget exhausted: ${body.examined}/${body.total} document(s) examined; ` +
        'unexamined documents are not verified healthy',
      nextAction: `krx memory check ${scopeLabel}`,
    });
  }
  return diagnostics;
}
