import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function packageManager(root: string): string | null {
  const candidates: Array<[string, string]> = [
    ['pnpm-lock.yaml', 'pnpm'],
    ['yarn.lock', 'yarn'],
    ['bun.lock', 'bun'],
    ['bun.lockb', 'bun'],
    ['package-lock.json', 'npm'],
    ['uv.lock', 'uv'],
    ['poetry.lock', 'poetry'],
    ['Pipfile.lock', 'pipenv'],
    ['go.mod', 'go'],
  ];
  return candidates.find(([file]) => existsSync(join(root, file)))?.[1] || null;
}

export function packageScripts(root: string): string[] {
  const path = join(root, 'package.json');
  if (!existsSync(path)) return [];
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    return Object.keys(value.scripts || {}).sort();
  } catch {
    return [];
  }
}
