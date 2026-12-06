import { readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { openSources } from './architecture/preflight-architecture.js';
import { moduleSpecifiers } from './architecture/preflight-architecture-ast.js';

type Check = (condition: unknown, message: string) => void;

function within(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !rel.startsWith('/'));
}

function checkProductImports(root: string, product: string, check: Check): void {
  const productRoot = join(root, 'packages', product, 'src');
  const evaluationRoot = join(root, 'packages', 'evaluation');
  const { relativePaths, sources } = openSources(productRoot, ['**/*.ts']);
  for (const path of relativePaths) {
    const source = sources.get(path);
    if (!source) continue;
    for (const specifier of moduleSpecifiers(source)) {
      const target = specifier.startsWith('.')
        ? resolveImport(dirname(join(productRoot, path)), specifier)
        : specifier;
      const forbidden =
        specifier === '@kyrbis/evaluation' ||
        specifier.startsWith('@kyrbis/evaluation/') ||
        (specifier.startsWith('.') && within(evaluationRoot, target));
      check(
        !forbidden,
        `packages/${product}/src/${path} must not depend on evaluation: ${specifier}`,
      );
    }
  }
}

function resolveImport(directory: string, specifier: string): string {
  return join(directory, specifier);
}

const evaluationRoot = 'packages/evaluation';

function publishesEvaluation(entry: string): boolean {
  const path = entry.replace(/^\.\//u, '').replace(/\/+$/u, '');
  return (
    path === evaluationRoot ||
    path.startsWith(`${evaluationRoot}/`) ||
    evaluationRoot.startsWith(`${path}/`)
  );
}

export function checkEvaluationPackageBoundary(root: string, check: Check): void {
  const packageRoot = join(root, 'packages', 'evaluation');
  const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
    name?: string;
    private?: boolean;
  };
  check(
    manifest.name === '@kyrbis/evaluation' && manifest.private === true,
    'Evaluation workspace must remain the private @kyrbis/evaluation package',
  );

  const packageManifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    files?: string[];
  };
  for (const path of packageManifest.files ?? []) {
    check(
      !publishesEvaluation(path),
      `npm package files must not publish evaluation catalogs, schemas, sources, or judge material: ${path}`,
    );
  }

  for (const product of ['cli', 'krx', 'shared']) {
    const productManifest = JSON.parse(
      readFileSync(join(root, 'packages', product, 'package.json'), 'utf8'),
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
      optionalDependencies?: Record<string, string>;
    };
    check(
      ![
        productManifest.dependencies,
        productManifest.devDependencies,
        productManifest.peerDependencies,
        productManifest.optionalDependencies,
      ].some((dependencies) => dependencies?.['@kyrbis/evaluation']),
      `packages/${product}/package.json must not depend on @kyrbis/evaluation`,
    );
    checkProductImports(root, product, check);
  }
}
