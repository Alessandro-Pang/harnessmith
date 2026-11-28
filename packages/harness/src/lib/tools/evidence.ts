import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { assertSafePath } from '@harnessmith/shared/filesystem/path';
import { parse } from 'yaml';
import { readBoundedRegularFile } from '../filesystem/bounded-file.js';
import { assertNoHighConfidenceSecretInValue } from '../security/secret-hygiene.js';
import type { ToolProbeEvidence } from './catalog.js';

const hostKeys = new Set([
  'apiTools',
  'applications',
  'authorizedRuntime',
  'mcp',
  'providers',
  'skills',
]);
const aliases = ['apiTools', 'applications', 'mcp', 'providers', 'skills'] as const;

export function readHostEvidence(path: string | undefined): ToolProbeEvidence | undefined {
  if (path === undefined) return undefined;
  const value = parse(
    readBoundedRegularFile(path, { maxBytes: 64 * 1024, subject: 'Host tool evidence' }).content,
  ) as unknown;
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Host tool evidence must be an object');
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !hostKeys.has(key)))
    throw new Error('Host tool evidence contains unknown fields');
  assertNoHighConfidenceSecretInValue(input, 'Host tool evidence');
  if (input.authorizedRuntime !== undefined && typeof input.authorizedRuntime !== 'boolean')
    throw new Error('Host tool evidence authorizedRuntime must be a boolean');
  const evidence: ToolProbeEvidence = {
    authorizedRuntime: input.authorizedRuntime === true,
  };
  for (const key of aliases) {
    if (input[key] === undefined) continue;
    if (
      !Array.isArray(input[key]) ||
      !input[key].every((entry) => typeof entry === 'string' && entry.trim().length > 0)
    )
      throw new Error(`Host tool evidence ${key} must be a string array`);
    evidence[key] = input[key] as string[];
  }
  return evidence;
}

const dependencyGroups = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];

function packageIdentity(value: string): string {
  return value.trim().toLowerCase().replace(/[_ .]/g, '-');
}

function packageMatches(content: string, dependency: string): boolean {
  const escaped = packageIdentity(dependency).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9_@./-])${escaped}(?=$|[^a-z0-9_@./-])`, 'im').test(content);
}

export interface ProjectEvidence {
  manifests: string[];
  packages: string[];
}

export function readProjectEvidence(
  projectRoot: string,
  files: readonly string[],
  targetDependencies: readonly string[] = [],
): ProjectEvidence {
  const manifests: string[] = [];
  const packages = new Set<string>();
  for (const file of [...new Set(files)]) {
    const target = resolve(projectRoot, file);
    assertSafePath(projectRoot, target);
    if (!existsSync(target)) continue;
    const relative = file.replaceAll('\\', '/');
    manifests.push(relative);
    if (relative === 'package.json') {
      const document = JSON.parse(
        readBoundedRegularFile(target, { maxBytes: 1024 * 1024, subject: 'Project manifest' })
          .content,
      ) as Record<string, unknown>;
      for (const group of dependencyGroups) {
        const dependencies = document[group];
        if (
          dependencies !== null &&
          typeof dependencies === 'object' &&
          !Array.isArray(dependencies)
        )
          for (const name of Object.keys(dependencies)) packages.add(name);
      }
    } else {
      const content = readBoundedRegularFile(target, {
        maxBytes: 1024 * 1024,
        subject: 'Project manifest',
      }).content;
      for (const dependency of targetDependencies)
        if (packageMatches(content, dependency)) packages.add(dependency);
    }
  }
  return { manifests, packages: [...packages] };
}
