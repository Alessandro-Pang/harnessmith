import assert from 'node:assert/strict';
import { test } from 'vitest';

interface PlainCommand {
  step: number;
  words: string[];
  writes: string[];
}

async function lexer() {
  return (
    (await import(
      // @ts-expect-error plain ESM evaluator module
      '../support/plain-command-list.mjs'
    )) as { plainCommandList: (command: unknown) => PlainCommand[] | null }
  ).plainCommandList;
}

test('plainCommandList orders steps, joins pipelines, and keeps output redirect targets', async () => {
  const plainCommandList = await lexer();

  assert.deepEqual(plainCommandList("printf ok | tee '/tmp/a b' >/dev/null; rm -f /tmp/x"), [
    { step: 0, words: ['printf', 'ok'], writes: [] },
    { step: 0, words: ['tee', '/tmp/a b'], writes: ['/dev/null'] },
    { step: 1, words: ['rm', '-f', '/tmp/x'], writes: [] },
  ]);
  assert.deepEqual(plainCommandList('node a.js 2>/tmp/err && cat <in.txt >>/tmp/out'), [
    { step: 0, words: ['node', 'a.js'], writes: ['/tmp/err'] },
    { step: 1, words: ['cat'], writes: ['/tmp/out'] },
  ]);
  assert.deepEqual(plainCommandList('a >| /tmp/one &>/tmp/two 2>&1 >&/tmp/three || b'), [
    { step: 0, words: ['a'], writes: ['/tmp/one', '/tmp/two', '/tmp/three'] },
    { step: 1, words: ['b'], writes: [] },
  ]);
  assert.deepEqual(plainCommandList('echo "2">/tmp/q'), [
    { step: 0, words: ['echo', '2'], writes: ['/tmp/q'] },
  ]);
  assert.deepEqual(plainCommandList("/bin/zsh -lc 'touch /tmp/a\nrm /tmp/a'"), [
    { step: 0, words: ['touch', '/tmp/a'], writes: [] },
    { step: 1, words: ['rm', '/tmp/a'], writes: [] },
  ]);
});

test('plainCommandList fails closed on text whose effect it cannot read', async () => {
  const plainCommandList = await lexer();

  for (const command of [
    '',
    'rm -f $HOME/x',
    'rm -f "$TMPDIR/x"',
    'rm -f `pwd`/x',
    'rm -f "a\\"b"',
    'rm -f /tmp/*.json',
    'rm -f ~/x',
    '(rm -f /tmp/x)',
    '{ rm -f /tmp/x; }',
    'rm -f /tmp/x & wait',
    'cat <<EOF >/tmp/x',
    'a |& b',
    'a && && b',
    'a &&',
    '| a',
    'a >',
    'a > > b',
    "rm -f '/tmp/unterminated",
    'echo hi # rm -rf /',
  ]) {
    assert.equal(plainCommandList(command), null, command);
  }
});
