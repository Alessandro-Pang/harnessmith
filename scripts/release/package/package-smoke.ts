import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readNpmPackageTarball } from './npm-tarball.js';
import { exerciseGlobalLauncher } from './package-smoke-global.js';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

type PackageManifest = {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  exports?: Record<string, string | { types?: string; import?: string }>;
  bin?: Record<string, string>;
};

function artifactArgument(args: string[]): string {
  const index = args.indexOf('--artifact');
  const value = index >= 0 ? args[index + 1] : undefined;
  if (!value) throw new Error('Usage: package-smoke --artifact <npm-tarball> [--online]');
  return value;
}

function writePackage(files: ReadonlyMap<string, Buffer>, root: string): PackageManifest {
  const packageRoot = join(root, 'node_modules', 'kyrbis');
  for (const [path, content] of files) {
    const target = join(packageRoot, path);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, content, { mode: 0o600 });
  }
  return JSON.parse(files.get('package.json')?.toString('utf8') ?? '{}') as PackageManifest;
}

function linkRuntimeDependencies(root: string, manifest: PackageManifest): void {
  const targetRoot = join(root, 'node_modules');
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    const target = join(targetRoot, name);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    symlinkSync(resolve(repositoryRoot, 'node_modules', name), target, 'junction');
  }
}

function verifyTypeScriptConsumer(root: string): void {
  const typesTarget = join(root, 'node_modules', '@types', 'node');
  mkdirSync(dirname(typesTarget), { recursive: true, mode: 0o700 });
  symlinkSync(resolve(repositoryRoot, 'node_modules', '@types', 'node'), typesTarget, 'junction');
  writeFileSync(
    join(root, 'consumer.mts'),
    `import { run } from 'kyrbis';
const result: Promise<number> = run([]);
void result;
// @ts-expect-error internal deep imports are not part of the public package contract.
import 'kyrbis/dist/shared/types.js';
`,
    { mode: 0o600 },
  );
  writeFileSync(
    join(root, 'tsconfig.json'),
    `${JSON.stringify({
      compilerOptions: {
        target: 'ES2023',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        types: ['node'],
      },
      include: ['consumer.mts'],
    })}\n`,
    { mode: 0o600 },
  );
  const result = spawnSync(
    process.execPath,
    [resolve(repositoryRoot, 'node_modules', 'typescript', 'bin', 'tsc'), '--project', root],
    { cwd: root, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test' } },
  );
  if (result.status !== 0) {
    throw new Error(`Packed package TypeScript consumer failed: ${result.stderr || result.stdout}`);
  }
}

// Explicit opt-in: a real `npm install --global` of the tarball with a fresh cache.
// This resolves dependencies from the registry and therefore requires network access.
function verifyGlobalLauncherOnline(artifact: string, root: string): string {
  const prefix = join(root, 'global-prefix');
  const home = join(root, 'global-home');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const installPackage = spawnSync(
    npm,
    [
      'install',
      '--global',
      resolve(artifact),
      '--prefix',
      prefix,
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--no-update-notifier',
      '--cache',
      join(root, 'npm-cache'),
    ],
    { cwd: root, encoding: 'utf8', env: { ...process.env, HOME: home, NODE_ENV: 'test' } },
  );
  if (installPackage.status !== 0) {
    throw new Error(
      `Packed package global installation failed: ${installPackage.stderr || installPackage.stdout}`,
    );
  }
  const binDirectory = process.platform === 'win32' ? prefix : join(prefix, 'bin');
  return exerciseGlobalLauncher(binDirectory, home);
}

// Default offline contract: stage the exact tarball bytes in npm's global layout and
// symlink the repository's installed production dependencies. No npm, no registry;
// both real bin launchers, PATH lookup, and the embedded Runtime are still exercised.
function verifyGlobalLauncherOffline(
  files: ReadonlyMap<string, Buffer>,
  manifest: PackageManifest,
  root: string,
): string {
  const prefix = join(root, 'global-prefix');
  const home = join(root, 'global-home');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const libRoot = process.platform === 'win32' ? prefix : join(prefix, 'lib');
  const packageRoot = join(libRoot, 'node_modules', 'kyrbis');
  writePackage(files, libRoot);
  linkRuntimeDependencies(packageRoot, manifest);
  const binDirectory = process.platform === 'win32' ? prefix : join(prefix, 'bin');
  mkdirSync(binDirectory, { recursive: true, mode: 0o700 });
  // Shim names come from the manifest bin keys; the bin values locate the packaged
  // launcher files, whose basenames stay technical (bin/kyrbis.mjs, bin/krx.mjs).
  for (const [name, target] of Object.entries(manifest.bin ?? {})) {
    chmodSync(join(packageRoot, target), 0o755);
    if (process.platform === 'win32') {
      writeFileSync(
        join(binDirectory, `${name}.cmd`),
        `@echo off\r\nnode "%~dp0node_modules\\kyrbis\\${target.split('/').join('\\')}" %*\r\n`,
        { mode: 0o700 },
      );
    } else {
      symlinkSync(join('..', 'lib', 'node_modules', 'kyrbis', target), join(binDirectory, name));
    }
  }
  return exerciseGlobalLauncher(binDirectory, home);
}

export function verifyPackageSmoke(
  artifact: string,
  options: { online?: boolean } = {},
): {
  version: string;
  exported: string[];
  globalBins: string[];
  runtimeVersion: string;
} {
  const tarball = readNpmPackageTarball(artifact);
  const root = mkdtempSync(join('/tmp', 'kyrbis-package-smoke-'));
  try {
    const manifest = writePackage(tarball.files, root);
    if (manifest.name !== 'kyrbis' || !manifest.version)
      throw new Error('Packed manifest has an invalid package identity');
    const entry = manifest.exports?.['.'];
    if (
      typeof entry !== 'object' ||
      entry.types !== './dist/cli.d.ts' ||
      entry.import !== './dist/cli.js'
    ) {
      throw new Error('Packed manifest does not expose the typed CLI entry');
    }
    if (manifest.bin?.kyrbis !== 'bin/kyrbis.mjs')
      throw new Error('Packed manifest does not expose the outer management launcher');
    if (manifest.bin?.krx !== 'bin/krx.mjs')
      throw new Error('Packed manifest does not expose the Runtime launcher');
    for (const path of ['bin/kyrbis.mjs', 'bin/krx.mjs']) {
      if (!tarball.files.has(path)) throw new Error(`Packed package is missing: ${path}`);
    }
    for (const path of ['dist/cli.d.ts', 'dist/cli.js.map', 'dist/krx.mjs.map']) {
      if (!tarball.files.has(path)) throw new Error(`Packed package is missing: ${path}`);
    }
    linkRuntimeDependencies(root, manifest);
    verifyTypeScriptConsumer(root);
    const script = `
      const pkg = await import('kyrbis');
      if (typeof pkg.run !== 'function') throw new Error('root import does not expose run');
      try {
        await import('kyrbis/dist/shared/types.js');
        throw new Error('internal deep import unexpectedly succeeded');
      } catch (error) {
        if (error?.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
      }
      const version = await import('node:fs').then(({ readFileSync }) =>
        readFileSync(new URL(import.meta.resolve('kyrbis/package.json')), 'utf8'));
      if (JSON.parse(version).version !== ${JSON.stringify(manifest.version)})
        throw new Error('root import resolved the wrong package version');
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, NODE_ENV: 'test' },
    });
    if (result.status !== 0) {
      throw new Error(`Packed package import smoke failed: ${result.stderr || result.stdout}`);
    }
    const runtimeVersion = options.online
      ? verifyGlobalLauncherOnline(artifact, root)
      : verifyGlobalLauncherOffline(tarball.files, manifest, root);
    return {
      version: manifest.version,
      exported: ['run'],
      globalBins: ['kyrbis', 'krx'],
      runtimeVersion,
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2);
  const result = verifyPackageSmoke(artifactArgument(args), { online: args.includes('--online') });
  console.log(`Package smoke passed for kyrbis@${result.version}: ${result.exported.join(', ')}`);
}
