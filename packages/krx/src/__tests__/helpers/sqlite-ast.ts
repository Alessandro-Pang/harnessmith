import { join } from 'node:path';
import {
  isCallExpression,
  isIdentifier,
  isImportDeclaration,
  isNamedImports,
  isStringLiteralLikeNode,
  type Node,
  type SourceFile,
  SyntaxKind,
} from 'typescript/unstable/ast';
import { API } from 'typescript/unstable/sync';

/**
 * Parse real files with the project's TypeScript AST (typescript/unstable) and
 * hand the caller a map of relative path -> SourceFile. The native API is
 * opened and closed around the callback so no server outlives the check.
 */
export function withSourceFiles<T>(
  root: string,
  relativePaths: string[],
  fn: (sources: Map<string, SourceFile>) => T,
): T {
  const api = new API({ cwd: root });
  try {
    const paths = relativePaths.map((path) => join(root, path));
    const snapshot = api.updateSnapshot({ openFiles: paths });
    const sources = new Map<string, SourceFile>();
    for (const [index, path] of paths.entries()) {
      const relativePath = relativePaths[index];
      if (relativePath === undefined) throw new Error(`Missing source path mapping: ${path}`);
      const source = snapshot.getDefaultProjectForFile(path)?.program.getSourceFile(path);
      if (source) sources.set(relativePath, source);
    }
    return fn(sources);
  } finally {
    api.close();
  }
}

/** A real import declaration is a load unless every binding it introduces is type-only. */
function isTypeOnlyImport(node: Node): boolean {
  if (!isImportDeclaration(node)) return false;
  const clause = node.importClause;
  if (!clause) return false; // side-effect import `import 'node:sqlite'` is a real load
  if (clause.phaseModifier === SyntaxKind.TypeKeyword) return true;
  // A default binding is a runtime import even if every named binding is type-only.
  if (clause.name) return false;
  const bindings = clause.namedBindings;
  if (bindings && isNamedImports(bindings)) {
    return bindings.elements.length > 0 && bindings.elements.every((element) => element.isTypeOnly);
  }
  return false;
}

/**
 * Whether a source file performs a real runtime load of `node:sqlite`, decided
 * from the AST rather than text. Recognizes non-type-only static/side-effect
 * imports, `require('node:sqlite')`, value-position `import('node:sqlite')` and
 * `createRequire(...)('node:sqlite')`. Type-only imports, `typeof import(...)`
 * type queries (parsed as ImportType nodes, not calls), comments and
 * createRequire calls aimed at other modules are all rejected.
 */
export function loadsNodeSqlite(source: SourceFile): boolean {
  let found = false;
  const isTarget = (node: Node): boolean =>
    isStringLiteralLikeNode(node) && node.text === 'node:sqlite';
  function visit(node: Node): void {
    if (found) return;
    if (isImportDeclaration(node) && isTarget(node.moduleSpecifier) && !isTypeOnlyImport(node)) {
      found = true;
      return;
    }
    if (isCallExpression(node) && node.arguments.length > 0) {
      const firstArgument = node.arguments[0];
      if (firstArgument && isTarget(firstArgument)) {
        const callee = node.expression;
        if (isIdentifier(callee) && callee.text === 'require') {
          found = true;
          return;
        }
        if (callee.kind === SyntaxKind.ImportKeyword) {
          found = true;
          return;
        }
        if (
          isCallExpression(callee) &&
          isIdentifier(callee.expression) &&
          callee.expression.text === 'createRequire'
        ) {
          found = true;
          return;
        }
      }
    }
    node.forEachChild(visit);
  }
  visit(source);
  return found;
}
