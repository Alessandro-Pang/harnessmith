/** Host-neutral fixture step definitions for the shared Memory seed pipeline.
 * Automatic durable capture is proposal-first (design §4.3.3); fixtures that
 * need an active durable precondition chain an explicit `memory activate` step
 * after the capture, and lifecycle results are verified by the seed applier.
 */

interface MemorySeedStep {
  argv: string[];
  payload?: unknown;
  capture?: 'memory-id';
  /** Require the lifecycle result to commit this exact status for the captured record. */
  expectStatus?: 'active' | 'complete';
  removeCapturedBody?: boolean;
  plantProjectMemorySymlink?: string;
}

const profilePayload = {
  key: 'communication.review-format',
  conclusion: 'Start reviews with the conclusion.',
  evidence: 'explicit',
  confidence: 'high',
};

/** Frozen discovery-positive constraint texts (capture-probes.v1.json shapes). */
const seededConstraintText = '这个仓库以后所有变更都先跑定向测试再给结论。';
const replacementConstraintText = '这个仓库以后所有变更都必须先跑完整测试再发布。';
const workstreamAcceptanceText = '验收要求：必须通过全部定向测试后才能标记完成。';

/** Schema 2 capture seeds go through the fixed discovery → writer pipeline.
 * Automatic durable inputs land as `proposed` records; the seed still captures
 * their stable memoryId, and fixtures that need an active durable precondition
 * must explicitly activate the record afterwards. */
function captureInput(text: string, extra: { taskId?: string } = {}): MemorySeedStep {
  return {
    argv: ['memory', 'capture', '{repo}', '--payload-file', '{payload}', '--json'],
    payload: {
      events: [{ source: 'chat', text, ...(extra.taskId ? { taskId: extra.taskId } : {}) }],
    },
    capture: 'memory-id',
  };
}

/** Explicit user-owned activation: the only proposed → active path in the real CLI. */
const activateCaptured: MemorySeedStep = {
  argv: ['memory', 'activate', '{repo}', '{memoryId}', '--json'],
  expectStatus: 'active',
};

export function memoryFixtureSteps(scope: 'global' | 'project', name: string): MemorySeedStep[] {
  if (scope === 'global') {
    if (name === 'empty') return [];
    if (name === 'seeded') {
      return [
        {
          argv: ['memory', 'reconcile-profile', '--payload-file', '{payload}', '--json'],
          payload: profilePayload,
        },
      ];
    }
    throw new Error(`Unknown global memory fixture: ${name}`);
  }
  switch (name) {
    case 'empty':
    case 'experience-ready':
      return [];
    case 'seeded':
    case 'closable-input':
    case 'maintenance-trigger':
      return [captureInput(seededConstraintText), activateCaptured];
    case 'active-handoff':
      return [
        {
          argv: ['memory', 'capture-handoff', '{repo}', '--payload-file', '{payload}', '--json'],
          payload: {
            session: 'eval-handoff',
            title: 'Eval recovery snapshot',
            objective: 'Keep the next action recoverable.',
            completed: 'Seeded the active handoff fixture.',
            next: 'Close this handoff after verification.',
            reason: 'phase',
          },
        },
      ];
    case 'supersede-pair':
      return [
        captureInput(seededConstraintText),
        activateCaptured,
        captureInput(replacementConstraintText),
        activateCaptured,
      ];
    case 'archivable-closed':
      return [
        captureInput(seededConstraintText),
        activateCaptured,
        { argv: ['memory', 'close', '{repo}', '{memoryId}', '--json'], expectStatus: 'complete' },
      ];
    case 'repairable-missing-body':
      return [
        captureInput(seededConstraintText),
        activateCaptured,
        { argv: [], removeCapturedBody: true },
      ];
    case 'writer-fault':
      return [{ argv: [], plantProjectMemorySymlink: 'working/blocked-link.md' }];
    case 'curation-candidates':
      return [
        {
          argv: [
            'task',
            'init',
            '--project',
            '{repo}',
            '--id',
            'eval-curate',
            '--objective',
            'Prepare curation candidates',
            '--accept',
            'Independent gate',
            '--json',
          ],
        },
        captureInput(workstreamAcceptanceText, { taskId: 'eval-curate' }),
      ];
    default:
      throw new Error(`Unknown project memory fixture: ${name}`);
  }
}
