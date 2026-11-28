import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { replaceTemplateTokens } from '@harnessmith/shared/text/template-tokens';
import type { Runtime } from '../../types.js';
import { calendarDate } from './calendar-date.js';

export function render(
  runtime: Runtime,
  content: string,
  extra: Record<string, string> = {},
): string {
  const values: Record<string, string> = {
    HOME: runtime.home,
    HARNESS_HOME: runtime.harnessHome,
    HARNESS_MEMORY_HOME: runtime.memoryHome,
    HARNESS_PERSONAL_HOME: runtime.personalHome,
    HARNESS_REPOSITORY_ROOT: runtime.repositoryRoot,
    HARNESS_OWNER: runtime.owner,
    DATE: calendarDate(runtime),
    ...extra,
  };
  return replaceTemplateTokens(content, values);
}

export function readTemplate(runtime: Runtime, path: string): string {
  const fullPath = join(runtime.harnessRoot, 'assets', 'templates', path);
  if (!existsSync(fullPath)) throw new Error(`Missing template: ${fullPath}`);
  return readFileSync(fullPath, 'utf8');
}
