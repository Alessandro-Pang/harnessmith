import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Command } from 'commander';
import { onTestFinished, test } from 'vitest';
import { createHarnessProgram } from '../../cli.js';
import { capturedIo, harnessRuntime, sourceHarnessRoot } from '../helpers/harness.js';

/** Every registered command path, e.g. `memory capture-handoff`. */
function registeredCommandPaths(command: Command, prefix: string[] = []): Set<string> {
  const paths = new Set<string>();
  for (const sub of command.commands) {
    const path = [...prefix, sub.name()];
    paths.add(path.join(' '));
    for (const nested of registeredCommandPaths(sub, path)) paths.add(nested);
  }
  return paths;
}

/** `<krx> ...` command references inside backticks, reduced to their command path. */
function skillCommandReferences(skill: string): string[] {
  const references: string[] = [];
  for (const match of skill.matchAll(/`<krx>\s+([^`]+)`/g)) {
    const tokens = (match[1] ?? '').trim().split(/\s+/);
    const path: string[] = [];
    for (const token of tokens) {
      if (token.startsWith('-') || token.startsWith('<') || token.startsWith('[')) break;
      path.push(token);
    }
    if (path.length > 0) references.push(path.join(' '));
  }
  return references;
}

test('SKILL.md command references match the Commander registration contract', () => {
  const root = mkdtempSync(join(tmpdir(), 'kyrbis-skill-commands-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const runtime = harnessRuntime(root);
  const { program } = createHarnessProgram(runtime, capturedIo());
  const registered = registeredCommandPaths(program);
  const skill = readFileSync(join(sourceHarnessRoot, 'SKILL.md'), 'utf8');
  const references = skillCommandReferences(skill);

  assert.ok(references.length > 0, 'SKILL.md must reference runtime commands');
  for (const reference of references) {
    assert.ok(registered.has(reference), `SKILL.md references unregistered command: ${reference}`);
  }

  // The schema 2 capture path replaces the removed legacy Markdown writers.
  for (const required of ['memory capture', 'memory capture-handoff', 'memory reconcile-profile']) {
    assert.ok(registered.has(required), `missing registered command: ${required}`);
    assert.ok(references.includes(required), `SKILL.md must reference ${required}`);
  }
  for (const legacy of [
    'capture-input',
    'capture-finding',
    'capture-experience',
    'handoff',
    'close-handoff',
  ]) {
    assert.equal(registered.has(`memory ${legacy}`), false, `legacy command revived: ${legacy}`);
    assert.equal(
      references.includes(`memory ${legacy}`),
      false,
      `SKILL.md still references legacy command: ${legacy}`,
    );
    assert.equal(skill.includes(`\`${legacy}\``), false, `SKILL.md still names ${legacy}`);
  }
});
