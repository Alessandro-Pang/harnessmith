import assert from 'node:assert/strict';
import { globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isBlock,
  isCallExpression,
  isFunctionDeclaration,
  isIdentifier,
  isIfStatement,
  isPrefixUnaryExpression,
  isPropertyAccessExpression,
  isReturnStatement,
  type Node,
  SyntaxKind,
} from 'typescript/unstable/ast';
import { onTestFinished, test } from 'vitest';
import { loadsNodeSqlite, withSourceFiles } from '../../../../__tests__/helpers/sqlite-ast.js';

/**
 * Static boundary contract for the SQLite wrapper refactor: business code in
 * `packages/krx/src` must only see the internal driver contracts, and only
 * `lib/memory/storage/driver/node-sqlite.ts` may load `node:sqlite`.
 * `packages/shared` stays SQLite-free. Test fixtures are exempt: they may open
 * raw connections to corrupt or inspect storage on purpose.
 */
const krxSrc = fileURLToPath(new URL('../../../../', import.meta.url));
const sharedSrc = fileURLToPath(new URL('../../../../../../shared/src/', import.meta.url));
const driverAdapter = 'lib/memory/storage/driver/node-sqlite.ts';

function productionFiles(root: string): string[] {
  return globSync('**/*.ts', { cwd: root })
    .map((path) => path.replaceAll('\\', '/'))
    .filter((path) => !path.split('/').includes('__tests__'))
    .sort();
}

test('driver contracts, diagnostics and adapter modules exist', () => {
  for (const name of ['contracts.ts', 'diagnostics.ts', 'node-sqlite.ts']) {
    const path = join(krxSrc, 'lib/memory/storage/driver', name);
    assert.ok(readFileSync(path, 'utf8').length > 0, `missing driver module: ${path}`);
  }
});

test('only the driver adapter loads node:sqlite or names DatabaseSync', () => {
  const files = productionFiles(krxSrc).filter((path) => path !== driverAdapter);
  const violations: string[] = [];
  withSourceFiles(krxSrc, files, (sources) => {
    for (const relativePath of files) {
      const source = sources.get(relativePath);
      assert.ok(source, `production file must parse: ${relativePath}`);
      if (loadsNodeSqlite(source)) violations.push(`${relativePath}: loads node:sqlite`);
      if (/\bDatabaseSync\b/.test(source.text))
        violations.push(`${relativePath}: names DatabaseSync`);
    }
  });
  assert.deepEqual(violations, []);
});

test('adapter keeps the warning filter before the createRequire load', () => {
  const content = readFileSync(join(krxSrc, driverAdapter), 'utf8');
  const warningImport = content.indexOf('sqlite-warning');
  const requireLoad = content.indexOf('createRequire(import.meta.url)');
  assert.ok(warningImport >= 0, 'adapter must import the sqlite warning filter');
  assert.ok(requireLoad >= 0, 'adapter must load node:sqlite through createRequire');
  assert.ok(warningImport < requireLoad, 'warning filter must precede the driver load');
  withSourceFiles(krxSrc, [driverAdapter], (sources) => {
    const source = sources.get(driverAdapter);
    assert.ok(source, 'adapter must parse');
    assert.ok(loadsNodeSqlite(source), 'adapter must actually load node:sqlite');
  });
});

test('storage-db owns opening through the adapter, not a raw driver load', () => {
  const content = readFileSync(join(krxSrc, 'lib/memory/storage/storage-db.ts'), 'utf8');
  assert.ok(content.includes("from './driver/node-sqlite.js'"), 'storage-db must use the adapter');
  assert.ok(content.includes("from './driver/contracts.js'"), 'storage-db must use the contracts');
});

test('packages/shared contains no SQLite code', () => {
  const violations: string[] = [];
  for (const relativePath of productionFiles(sharedSrc)) {
    const content = readFileSync(join(sharedSrc, relativePath), 'utf8');
    if (/sqlite|DatabaseSync/i.test(content)) violations.push(relativePath);
  }
  assert.deepEqual(violations, []);
});

/**
 * The load detector must recognize a real runtime `node:sqlite` load and reject
 * type-only imports, `typeof import(...)` type queries, comments and
 * createRequire calls aimed at other modules. Inline fixtures prove both sides.
 */
test('node:sqlite load detector accepts real loads and rejects type queries, comments, other targets', () => {
  const fixtures: Record<string, { code: string; loads: boolean }> = {
    'real-create-require.ts': {
      code:
        "import { createRequire } from 'node:module';\n" +
        "const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');\n" +
        'export default DatabaseSync;\n',
      loads: true,
    },
    'real-static-import.ts': {
      code: "import { DatabaseSync } from 'node:sqlite';\nexport default DatabaseSync;\n",
      loads: true,
    },
    'real-require.ts': {
      code: "const m = require('node:sqlite');\nexport default m;\n",
      loads: true,
    },
    'real-dynamic-import.ts': {
      code: "const m = import('node:sqlite');\nexport default m;\n",
      loads: true,
    },
    'mixed-default-and-type-import.ts': {
      code:
        "import sqlite, { type DatabaseSync } from 'node:sqlite';\n" +
        'export type U = DatabaseSync;\nexport default sqlite;\n',
      loads: true,
    },
    'type-only-import.ts': {
      code: "import type { DatabaseSync } from 'node:sqlite';\nexport type U = DatabaseSync;\n",
      loads: false,
    },
    'type-query.ts': {
      code: "type T = typeof import('node:sqlite');\nexport type U = T;\n",
      loads: false,
    },
    'comment-only.ts': {
      code: "// require('node:sqlite')\n/* import 'node:sqlite' */\nexport const x = 1;\n",
      loads: false,
    },
    'other-target.ts': {
      code:
        "import { createRequire } from 'node:module';\n" +
        "const fs = createRequire(import.meta.url)('node:fs');\n" +
        'export default fs;\n',
      loads: false,
    },
  };
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-sqlite-load-detector-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const names = Object.keys(fixtures);
  for (const name of names) writeFileSync(join(root, name), fixtures[name]?.code ?? '');
  withSourceFiles(root, names, (sources) => {
    for (const name of names) {
      const source = sources.get(name);
      assert.ok(source, `fixture must parse: ${name}`);
      const expected = fixtures[name]?.loads;
      assert.equal(loadsNodeSqlite(source), expected, `${name}: expected loads=${expected}`);
    }
  });
});

/**
 * Static contract: withSqliteDiagnostics must short-circuit to `return action()`
 * when the operation's channel has no listener and no observer is injected, and
 * that fast-path must sit before any performance.now() timing or sqlDigest()
 * hashing. Positions come from the AST, not a fragile runtime timing threshold.
 */
test('withSqliteDiagnostics fast-path returns action() before any timing or hashing', () => {
  const relativePath = 'lib/memory/storage/driver/diagnostics.ts';
  withSourceFiles(krxSrc, [relativePath], (sources) => {
    const source = sources.get(relativePath);
    assert.ok(source, 'diagnostics.ts must parse');
    let fn: Node | undefined;
    const findFunction = (node: Node): void => {
      if (isFunctionDeclaration(node) && node.name?.text === 'withSqliteDiagnostics') fn = node;
      node.forEachChild(findFunction);
    };
    findFunction(source);
    assert.ok(fn && isFunctionDeclaration(fn), 'withSqliteDiagnostics must exist');
    const body = fn.body;
    assert.ok(body && isBlock(body), 'withSqliteDiagnostics must have a block body');

    const returnsAction = (statement: Node): boolean => {
      const inner =
        isBlock(statement) && statement.statements.length === 1
          ? statement.statements[0]
          : statement;
      return (
        !!inner &&
        isReturnStatement(inner) &&
        !!inner.expression &&
        isCallExpression(inner.expression) &&
        isIdentifier(inner.expression.expression) &&
        inner.expression.expression.text === 'action' &&
        inner.expression.arguments.length === 0
      );
    };
    let fastPath: Node | undefined;
    for (const statement of body.statements) {
      if (isIfStatement(statement) && returnsAction(statement.thenStatement)) {
        fastPath = statement;
        break;
      }
    }
    assert.ok(fastPath && isIfStatement(fastPath), 'fast-path if returning action() must exist');

    const negated: Node[] = [];
    const collectNegations = (node: Node): void => {
      if (isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken)
        negated.push(node.operand);
      node.forEachChild(collectNegations);
    };
    collectNegations(fastPath.expression);
    assert.ok(
      negated.some((node) => isIdentifier(node) && node.text === 'observer'),
      'fast-path must guard on !observer',
    );
    assert.ok(
      negated.some((node) => isCallExpression(node)),
      'fast-path must guard on channel listener presence',
    );

    let timingStart = Number.POSITIVE_INFINITY;
    let digestStart = Number.POSITIVE_INFINITY;
    const collectPositions = (node: Node): void => {
      if (isCallExpression(node)) {
        const callee = node.expression;
        if (
          isPropertyAccessExpression(callee) &&
          isIdentifier(callee.expression) &&
          callee.expression.text === 'performance' &&
          isIdentifier(callee.name) &&
          callee.name.text === 'now'
        )
          timingStart = Math.min(timingStart, node.pos);
        if (isIdentifier(callee) && callee.text === 'sqlDigest')
          digestStart = Math.min(digestStart, node.pos);
      }
      node.forEachChild(collectPositions);
    };
    collectPositions(body);
    assert.ok(Number.isFinite(timingStart), 'performance.now() must be present');
    assert.ok(Number.isFinite(digestStart), 'sqlDigest() must be present');
    assert.ok(fastPath.pos < timingStart, 'fast-path must precede performance.now()');
    assert.ok(fastPath.pos < digestStart, 'fast-path must precede sqlDigest()');
  });
});
