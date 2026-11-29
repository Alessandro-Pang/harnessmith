import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkEvalRunSchemaAdapterEnum } from '@kyrbis/evaluation/contracts/eval-run-schema';

type Check = (condition: unknown, message: string) => void;

function read(path: string): string {
  return readFileSync(path, 'utf8');
}

function checkPublicGuidance(root: string, version: string, check: Check): void {
  const guidance = new Map([
    ['README.md', read(join(root, 'README.md'))],
    ['README.en.md', read(join(root, 'README.en.md'))],
    ['SECURITY.md', read(join(root, 'SECURITY.md'))],
    ['llms.txt', read(join(root, 'llms.txt'))],
  ]);
  check(
    guidance.get('llms.txt')?.includes('Release channel: npm registry (`latest` dist-tag)'),
    'llms.txt must identify the registry release channel',
  );
  check(
    guidance.get('SECURITY.md')?.includes('The latest published release receives security fixes'),
    'SECURITY.md must identify the support policy',
  );
  for (const [path, content] of guidance) {
    check(!content.includes(version), `${path} must not duplicate the package version`);
  }
}

function checkEvalAdapterEnum(root: string, check: Check): void {
  const result = checkEvalRunSchemaAdapterEnum(root);
  check(
    result.ok,
    `packages/evaluation/schemas/run.schema.json host.adapter.enum must match adapter registry: ${result.expected.join(', ')}`,
  );
}

function checkCiWorkflow(root: string, check: Check): void {
  const workflow = read(join(root, '.github', 'workflows', 'ci.yml'));
  check(
    /pnpm\/action-setup@[0-9a-f]{40} # v6/.test(workflow),
    'CI must set up pnpm with the supported pinned action',
  );
  check(
    workflow.includes('pnpm install --frozen-lockfile --ignore-scripts'),
    'CI must install the frozen pnpm lockfile without lifecycle scripts',
  );
  check(!workflow.includes('npm ci'), 'CI must not install dependencies with npm');
}

function checkPackageLaunchers(
  root: string,
  bin: Record<string, string> | undefined,
  check: Check,
): void {
  check(bin?.kyrbis === 'bin/kyrbis.mjs', 'outer package bin mapping is invalid');
  check(bin?.krx === 'bin/krx.mjs', 'Runtime package bin mapping is invalid');
  check(existsSync(join(root, 'bin', 'kyrbis.mjs')), 'outer CLI launcher is missing');
  check(existsSync(join(root, 'bin', 'krx.mjs')), 'Runtime CLI launcher is missing');
}

export function checkPackage(root: string, harnessRoot: string, check: Check): void {
  const manifest = JSON.parse(read(join(root, 'package.json'))) as {
    name?: string;
    version?: string;
    bin?: Record<string, string>;
    files?: string[];
    packageManager?: string;
    scripts?: Record<string, string>;
  };
  check(manifest.name === 'kyrbis', 'package name must remain kyrbis');
  check(Boolean(manifest.version), 'package version is missing');
  check(manifest.packageManager === 'pnpm@10.13.0', 'package manager must remain pnpm@10.13.0');
  check(existsSync(join(root, 'pnpm-lock.yaml')), 'pnpm-lock.yaml is missing');
  check(
    !existsSync(join(root, 'package-lock.json')),
    'package-lock.json conflicts with the pnpm lockfile',
  );
  for (const [name, command] of Object.entries(manifest.scripts ?? {})) {
    check(
      !/(^|[;&|]\s*)npm run\b/.test(command),
      `package script ${name} must compose scripts with pnpm`,
    );
  }
  checkPackageLaunchers(root, manifest.bin, check);
  for (const required of [
    'bin',
    'dist',
    'template/entry/AGENTS.md',
    'template/skills/krx-harness/SKILL.md',
    'template/skills/krx-harness/docs',
    'template/skills/krx-harness/manifest.json',
    'template/skills/krx-harness/assets/data',
    'template/skills/krx-harness/assets/schemas',
    'template/skills/krx-harness/assets/templates',
    'config/contracts/diagnostics-report.schema.json',
    'config/contracts/portable-config-bundle.schema.json',
    'packages/evaluation/catalog/behavior/scenarios.v1.json',
    'packages/evaluation/catalog/behavior/scenarios.schema.json',
    'packages/evaluation/schemas/run.schema.json',
    'packages/evaluation/catalog/coverage/capabilities.v2.json',
    'packages/evaluation/catalog/coverage/capabilities.schema.json',
    'packages/evaluation/catalog/prompt-rules/prompt-rule-matrix.v1.json',
    'packages/evaluation/catalog/prompt-rules/prompt-rule-matrix.schema.json',
    'llms.txt',
  ]) {
    check(manifest.files?.includes(required), `npm package files is missing ${required}`);
  }
  for (const sourceOnly of [
    'CHANGELOG.md',
    'CONTRIBUTING.md',
    'RELEASING.md',
    'apps/docs/site/zh/concepts/architecture.md',
    'packages/evaluation/MAINTAINING.md',
    'packages/evaluation/schemas/run.example.json',
  ]) {
    check(
      !manifest.files?.includes(sourceOnly),
      `npm package files includes source-only material ${sourceOnly}`,
    );
  }
  check(
    !manifest.files?.some(
      (path) =>
        path === 'template' || path.includes('krx-harness/src') || path.includes('__tests__'),
    ),
    'npm package files must not publish TypeScript sources or test directories',
  );
  check(existsSync(join(harnessRoot, 'SKILL.md')), 'Harness skill entry point is missing');
  check(existsSync(join(root, 'dist', 'krx.mjs')), 'Harness bundle is missing; run pnpm run build');
  check(
    !existsSync(join(harnessRoot, 'scripts')),
    'distributed skill must not contain a CLI launcher',
  );
  check(
    !existsSync(join(harnessRoot, 'dist')),
    'distributed skill must not contain a Runtime copy',
  );

  checkCiWorkflow(root, check);
  checkPublicGuidance(root, manifest.version || '', check);
  checkEvalAdapterEnum(root, check);
}
