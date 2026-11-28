import { join } from 'node:path';
import type { Adapter } from '../shared/types.js';
import {
  type AdapterResolveContext,
  gitExcludePath,
  hostAdapter,
  projectRoot,
} from './host-adapter.js';
import { instructionRenderer } from './instruction-formats.js';

const cursorIgnoreLines = [
  '/skills/krx-harness',
  '/skills/krx-harness.backup-*',
  '/AGENTS.md',
  '/.kyrbis/',
  '/.kyrbis-stage-*',
  '/.kyrbis-restore-*',
  '/.kyrbis-operation.lock',
  '/rules/krx-harness.mdc',
  '/*.backup-*',
  '/rules/krx-harness.mdc.backup-*',
];

/**
 * Cursor rules are project-scoped: the project `.cursor/` receives rendered always-on
 * instructions plus a rendered `.mdc` rule (Cursor needs frontmatter, so it cannot share
 * the entry file). Everything is excluded from Git and from Cursor indexing.
 */
export function resolveCursorAdapter({ project, userData }: AdapterResolveContext): Adapter {
  const root = projectRoot(project);
  const agentHome = join(root, '.cursor');
  const excludePath = gitExcludePath(root);
  return hostAdapter('cursor', agentHome, userData, {
    project: root,
    renderInstructions: [
      { path: join(agentHome, 'rules', 'krx-harness.mdc'), render: instructionRenderer('mdc') },
    ],
    localIgnoreFiles: [
      ...(excludePath
        ? [
            {
              path: excludePath.path,
              root: excludePath.root,
              preserveEmpty: true,
              lines: [
                ...[...cursorIgnoreLines, '/.ignore'].map((line) => `/.cursor${line}`),
                '/.agents/',
                '/skills-lock.json',
              ],
            },
          ]
        : []),
      { path: join(agentHome, '.ignore'), lines: cursorIgnoreLines },
    ],
  });
}
