import { dirname, join, resolve } from 'node:path';
import { openSources } from './architecture/preflight-architecture.js';
import {
  moduleSpecifiers,
  normalizeArchitecturePath,
} from './architecture/preflight-architecture-ast.js';

type Check = (condition: unknown, message: string) => void;

/**
 * WP1 T01-03/04 structural contract guard (final optimization plan §4.7).
 *
 * The schema 2 Memory storage and the portable Memory record paths must never
 * read or write the legacy Markdown format: no frontmatter reader, no legacy
 * root validation, no legacy file writer and no dual-write/fallback. This is an
 * AST import-graph check, not a keyword scan, so a rename or reformat cannot
 * silently disable it. The independent file-based Task store keeps its own
 * generic transaction primitives and is intentionally out of scope here.
 */
const legacyMarkdownModules = new Set([
  'lib/contract/frontmatter',
  'lib/memory/core/memory-validation',
  'lib/memory/core/memory-path',
  'lib/memory/core/memory-write',
  'lib/memory/core/memory-preflight',
  'lib/memory/core/memory-core',
]);

/** Schema 2 storage + portable Memory selection/inspect units (relative to src). */
const schema2MemoryUnits = [
  'lib/memory/storage',
  'lib/memory/lifecycle/document-lifecycle.ts',
  'lib/memory/maintenance/memory-maintenance.ts',
  'lib/memory/maintenance/memory-source-maintenance.ts',
  'lib/memory/curation/memory-curation-documents.ts',
  'lib/memory/finding/memory-promotion-contract.ts',
  'lib/memory/finding/finding-body.ts',
  'lib/memory/handoff/handoff-store.ts',
  'lib/memory/handoff/handoff-identity.ts',
  'lib/memory/project/project-memory-snapshot.ts',
  'lib/workflow/workflow-relations.ts',
  'lib/backup/bundle/backup-selection.ts',
  'lib/backup/bundle/backup-record-inspect.ts',
  'lib/backup/bundle/backup-manifest.ts',
  'lib/backup/bundle/backup-paths.ts',
  'lib/backup/bundle/backup-work-state.ts',
  'lib/backup/bundle/handoff-transfer.ts',
  'lib/backup/bundle/task-transfer.ts',
];

function resolvesToLegacyModule(fromFile: string, specifier: string, sourceRoot: string): boolean {
  if (!specifier.startsWith('.')) return false;
  const target = normalizeArchitecturePath(
    resolve(dirname(join(sourceRoot, fromFile)), specifier),
  ).replace(/\.[cm]?[jt]s$/u, '');
  const relativeToSrc = normalizeArchitecturePath(
    target.startsWith(sourceRoot) ? target.slice(sourceRoot.length + 1) : target,
  );
  return legacyMarkdownModules.has(relativeToSrc);
}

export function checkSchema2MemoryPurity(sourceRoot: string, check: Check): void {
  const patterns = schema2MemoryUnits.map((unit) =>
    unit.endsWith('.ts') ? unit : `${unit}/**/*.ts`,
  );
  const { relativePaths, sources } = openSources(sourceRoot, patterns);
  if (relativePaths.length === 0) {
    check(false, 'schema 2 Memory purity check found no sources');
    return;
  }
  let failures = 0;
  for (const relativePath of relativePaths) {
    const source = sources.get(relativePath);
    if (!source) {
      failures += 1;
      check(false, `${relativePath}: TypeScript could not parse schema 2 Memory source`);
      continue;
    }
    for (const specifier of moduleSpecifiers(source)) {
      if (resolvesToLegacyModule(relativePath, specifier, sourceRoot)) {
        failures += 1;
        check(
          false,
          `${relativePath}: schema 2 Memory path must not use legacy Markdown reader/writer: ${specifier}`,
        );
      }
    }
  }
  if (failures === 0) {
    check(
      true,
      'Schema 2 Memory storage and portable record paths are free of legacy Markdown readers/writers',
    );
  }
}

/**
 * Every public command implementation must be reachable from the CLI entry via
 * the program registration graph. An unreachable command module is an
 * unregistered/dead command and fails closed; this keeps the help surface and
 * the runtime command set identical.
 */
export function checkCommandRegistration(sourceRoot: string, check: Check): void {
  const { relativePaths, sources } = openSources(sourceRoot, ['**/*.ts']);
  const importers = new Map<string, string[]>();
  for (const relativePath of relativePaths) {
    const source = sources.get(relativePath);
    if (!source) continue;
    const targets: string[] = [];
    for (const specifier of moduleSpecifiers(source)) {
      if (!specifier.startsWith('.')) continue;
      const base = normalizeArchitecturePath(
        resolve(dirname(join(sourceRoot, relativePath)), specifier),
      );
      for (const candidate of [
        base.replace(/\.js$/u, '.ts'),
        `${base}.ts`,
        join(base, 'index.ts'),
      ]) {
        const rel = normalizeArchitecturePath(candidate).startsWith(sourceRoot)
          ? normalizeArchitecturePath(candidate).slice(sourceRoot.length + 1)
          : normalizeArchitecturePath(candidate);
        if (sources.has(rel)) {
          targets.push(rel);
          break;
        }
      }
    }
    importers.set(relativePath, targets);
  }
  const entry = 'cli.ts';
  const reachable = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const current = queue.pop() as string;
    if (reachable.has(current)) continue;
    reachable.add(current);
    for (const next of importers.get(current) ?? []) queue.push(next);
  }
  const commandModules = relativePaths.filter((path) => path.startsWith('commands/'));
  const orphans = commandModules.filter((path) => !reachable.has(path));
  for (const orphan of orphans) {
    check(false, `${orphan}: command implementation is not registered from the CLI entry`);
  }
  if (orphans.length === 0) {
    check(
      true,
      `All ${commandModules.length} command implementations are registered from the CLI entry`,
    );
  }
}
