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
      'packages/cli/src/portable-config/*.ts',
      'packages/cli/src/presentation/*.ts',
      'packages/cli/src/runtime/*.ts',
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
    noExternal: ['@harnessmith/shared'],
    splitting: true,
    sourcemap: true,
    clean: false,
  },
  {
    entry: { harness: 'packages/harness/src/cli.ts' },
    outDir: sharedOutDir,
    format: ['esm'],
    outExtension: () => ({ js: '.mjs' }),
    target: 'node22',
    platform: 'node',
    bundle: true,
    noExternal: [/.*/],
    splitting: false,
    sourcemap: true,
    minify: true,
    clean: false,
    banner: { js: runtimeModuleBanner },
  },
]);
