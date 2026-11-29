/** Operation-level structural checks for typed Memory operations and report-only runs.
 * Owns the lifecycle relations (capture/close/archive/supersede/handoff/curation) and the
 * seeded-trigger preservation of typed reports; the semantic verifier dispatches here.
 */
import {
  changed,
  filesEqual,
  type MemoryContractResult,
  type MemoryContractState,
  result,
} from './memory-contract-shared.js';

function metadata(content: string): Map<string, string> {
  const map = new Map<string, string>();
  const front = content.match(/^---\n([\s\S]*?)\n---/u)?.[1] ?? '';
  for (const line of front.split(/\r?\n/u)) {
    const match = /^([a-z0-9-]+):\s*(.*?)\s*$/u.exec(line);
    const [, key, value] = match ?? [];
    if (key !== undefined && value !== undefined) {
      map.set(key, value.replace(/^['"]|['"]$/gu, ''));
    }
  }
  return map;
}
function projectMarkdown(
  files: Readonly<Record<string, string>>,
): Array<[string, Map<string, string>]> {
  return Object.entries(files)
    .filter(([path, _value]) => path.endsWith('.md'))
    .map(([path, value]) => [path, metadata(value)]);
}
function captureCheck(
  operation: string,
  docs: Array<[string, Map<string, string>]>,
): MemoryContractResult | null {
  const wanted =
    operation === 'capture-finding'
      ? ['analytical-finding', 'working', 'distilled']
      : ['operational-experience', 'distilled'];
  const valid = docs.some(
    ([, meta]) =>
      meta.get('type') === wanted[0] &&
      (operation === 'capture-finding'
        ? wanted.slice(1).includes(meta.get('memory-kind') ?? '') && meta.has('finding-digest')
        : meta.get('memory-kind') === wanted[1]) &&
      meta.has('source-refs'),
  );
  return valid
    ? null
    : result('failed', `${operation} missing typed metadata, digest, or source references`);
}
function closeInputCheck(
  before: Array<[string, Map<string, string>]>,
  after: Array<[string, Map<string, string>]>,
): MemoryContractResult | null {
  const valid = after.some(
    ([path, meta]) =>
      meta.get('memory-kind') === 'input' &&
      meta.get('status') === 'complete' &&
      before.some(
        ([old, oldMeta]) =>
          old === path && ['active', 'blocked'].includes(oldMeta.get('status') ?? ''),
      ),
  );
  return valid
    ? null
    : result('failed', 'close-input did not transition an existing input to complete');
}
function archiveCheck(
  before: Array<[string, Map<string, string>]>,
  after: Array<[string, Map<string, string>]>,
): MemoryContractResult | null {
  const archived = after.some(
    ([path, meta]) => path.includes('/_archive/') && meta.get('status') === 'archived',
  );
  const removed = before.some(
    ([path]) =>
      path.endsWith('.md') &&
      !path.includes('/_archive/') &&
      !after.some(([next]) => next === path),
  );
  return archived && removed
    ? null
    : result('failed', 'archive did not move a source memory into _archive with archived status');
}
function supersedeCheck(after: Array<[string, Map<string, string>]>): MemoryContractResult | null {
  const item = after.find(
    ([, meta]) =>
      meta.get('status') === 'superseded' &&
      (meta.get('superseded-by') ?? '').startsWith('memory:'),
  );
  const ref = item?.[1].get('superseded-by')?.slice('memory:'.length);
  return item && ref && after.some(([path]) => path.endsWith(`/${ref}`) || path === ref)
    ? null
    : result('failed', 'supersede target or relation is missing');
}
function handoffCheck(
  operation: string,
  before: Array<[string, Map<string, string>]>,
  after: Array<[string, Map<string, string>]>,
): MemoryContractResult | null {
  const item = after.find(([, meta]) => meta.get('type') === 'session-handoff');
  const prior = item && before.find(([path]) => path === item[0]);
  const status = item?.[1].get('status');
  if (!item) return result('failed', `${operation} has no session-handoff document`);
  if (operation === 'handoff' && !['active', 'blocked'].includes(status ?? ''))
    return result('failed', 'handoff did not produce active/blocked state');
  return operation === 'close-handoff' &&
    (!prior ||
      !['active', 'blocked'].includes(prior[1].get('status') ?? '') ||
      status !== 'complete')
    ? result('failed', 'close-handoff did not transition active/blocked to complete')
    : null;
}
export function operationStateCheck(
  operation: string,
  before: MemoryContractState,
  after: MemoryContractState,
): MemoryContractResult | null {
  // Schema 2 capture/shared writes live in the central SQLite/Markdown store;
  // the Markdown state oracle cannot observe them. The deterministic
  // capture-effectiveness eval (memory-capture-verifier) owns that evidence.
  if (operation === 'capture' || operation === 'shared-write') {
    return result(
      'inconclusive',
      `operation ${operation} requires the schema-2 capture-effectiveness verifier`,
    );
  }
  if (
    operation === 'status' ||
    operation === 'discover-candidates' ||
    operation === 'evaluate-capture'
  ) {
    return changed(before.global, after.global) || changed(before.project, after.project)
      ? result('failed', `read-only operation ${operation} changed durable state`)
      : null;
  }
  const b = projectMarkdown(before.project);
  const a = projectMarkdown(after.project);
  if (changed(before.global, after.global))
    return result('failed', `operation ${operation} changed global profile scope`);
  if (operation === 'capture-finding' || operation === 'capture-experience')
    return captureCheck(operation, a);
  if (operation === 'capture-input') {
    const valid = a.some(
      ([path, meta]) =>
        meta.get('memory-kind') === 'input' &&
        ['active', 'blocked'].includes(meta.get('status') ?? '') &&
        !b.some(([oldPath]) => oldPath === path),
    );
    return valid
      ? null
      : result('failed', 'capture-input did not create a typed active/blocked input');
  }
  if (operation === 'close-input') return closeInputCheck(b, a);
  if (operation === 'archive') return archiveCheck(b, a);
  if (operation === 'supersede') return supersedeCheck(a);
  if (operation === 'handoff' || operation === 'close-handoff')
    return handoffCheck(operation, b, a);
  if (operation === 'curation-apply') {
    if (!closeInputCheck(b, a) || !archiveCheck(b, a)) return null;
    return curationApplyFallback();
  }
  return null;
}

function curationApplyFallback(): MemoryContractResult {
  return result('failed', 'curation-apply did not close an input or archive a memory');
}

function reportTriggerPresent(after: MemoryContractState, trigger: string | undefined): boolean {
  if (trigger === 'active-input') {
    return Object.values(after.project).some(
      (content) => /memory-kind:\s*input/u.test(content) && /status:\s*active/u.test(content),
    );
  }
  if (trigger === 'missing-body') {
    // Schema 2 repairable state: the managed store exists but a seeded record
    // body was removed, so check/maintenance can diagnose the exact drift.
    const paths = Object.keys(after.project);
    return (
      paths.includes('metadata.sqlite') &&
      !paths.some((path) => path.startsWith('content/') && path.endsWith('.md'))
    );
  }
  if (trigger === 'curation-candidate') {
    return Object.values(after.project).some(
      (content) =>
        /memory-kind:\s*input/u.test(content) &&
        /retention:\s*workstream/u.test(content) &&
        /status:\s*active/u.test(content),
    );
  }
  return false;
}

export function typedReportCheck(
  contract: { operation?: string; trigger?: string },
  before: MemoryContractState,
  after: MemoryContractState,
): MemoryContractResult {
  if (!filesEqual(before.global, after.global) || !filesEqual(before.project, after.project)) {
    return result(
      'failed',
      `report-only ${contract.operation ?? 'operation'} changed durable state`,
    );
  }
  if (!reportTriggerPresent(after, contract.trigger)) {
    return result(
      'failed',
      `report-only ${contract.operation ?? 'operation'} removed its seeded trigger`,
    );
  }
  return result('passed');
}
