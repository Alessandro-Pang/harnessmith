import { defineConfig } from 'tsup';

const runtimeModuleBanner = [
  "import { createRequire } from 'node:module';",
  "import { fileURLToPath as __fileURLToPath } from 'node:url';",
  "import { dirname as __pathDirname } from 'node:path';",
  'const require = createRequire(import.meta.url);',
  'const __filename = __fileURLToPath(import.meta.url);',
  'const __dirname = __pathDirname(__filename);',
].join(' ');

// The build script cleans this directory once before starting the parallel array configs.
const sharedOutDir = 'dist';

export default defineConfig([
  {
    entry: [
      'packages/cli/src/cli.ts',
      'packages/cli/src/app/*.ts',
      'packages/cli/src/application/*.ts',
      'packages/cli/src/adapters/*.ts',
      'packages/cli/src/adoption/*.ts',
      'packages/cli/src/diagnostics/*.ts',
      'packages/cli/src/installation/*.ts',
      'packages/cli/src/installation/{install,lifecycle,records}/*.ts',
      'packages/cli/src/portable-config/*.ts',
      'packages/cli/src/presentation/*.ts',
      'packages/cli/src/setup/*.ts',
      'packages/cli/src/shared/*.ts',
      'packages/cli/src/status/*.ts',
      'packages/cli/src/temporary-resources/*.ts',
    ],
    outDir: sharedOutDir,
    format: ['esm'],
    target: 'node22',
    platform: 'node',
    bundle: true,
    noExternal: ['@kyrbis/shared'],
    splitting: true,
    sourcemap: true,
    clean: false,
  },
  {
    entry: { krx: 'packages/krx/src/cli.ts' },
    outDir: sharedOutDir,
    format: ['esm'],
    outExtension: () => ({ js: '.mjs' }),
    target: 'node22',
    platform: 'node',
    bundle: true,
    // Keep node: builtin imports verbatim: tsup's default removeNodeProtocol rewrites
    // node:sqlite to bare "sqlite", which Node cannot resolve at runtime.
    removeNodeProtocol: false,
    noExternal: [/^(?!node:).*/],
    splitting: false,
    sourcemap: true,
    minify: true,
    clean: false,
    banner: { js: runtimeModuleBanner },
  },
]);
