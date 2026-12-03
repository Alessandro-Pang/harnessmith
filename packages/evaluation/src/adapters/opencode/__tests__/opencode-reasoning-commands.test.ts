import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  isCanonicalSectionRead,
  isReasoningResultWrite,
} from '../reasoning/reasoning-commands.mjs';
import { isUnrecognizedResultMutation } from '../reasoning/reasoning-result-write.mjs';

const canonical = '/fixture/home/.agents/skills/krx-harness/docs/references/reasoning-modes.md';

/**
 * Strict non-programmable reader shapes: the canonical path is the sole file
 * argument, and head/tail accept exactly one positive `-n` line-count flag.
 */
const acceptedCases: Array<{ name: string; command: string; path?: string }> = [
  { name: 'bare cat', command: `cat ${canonical}` },
  { name: 'quoted cat', command: `cat '${canonical}'` },
  { name: 'bare head', command: `head ${canonical}` },
  { name: 'bare tail', command: `tail ${canonical}` },
  { name: 'head -n count', command: `head -n 80 ${canonical}` },
  { name: 'tail -n count', command: `tail -n 100 ${canonical}` },
  {
    name: 'quoted path with spaces',
    command: `cat '/fixture home/reasoning modes.md'`,
    path: '/fixture home/reasoning modes.md',
  },
  { name: 'fixed bash -lc unwrap', command: `/bin/bash -lc 'cat ${canonical}'` },
  { name: 'fixed zsh -lc unwrap', command: `/bin/zsh -lc 'head -n 80 ${canonical}'` },
];

test.for(acceptedCases)('canonical section read accepts $name', ({ command, path }) => {
  assert.equal(isCanonicalSectionRead(command, path ?? canonical), true);
});

/**
 * Known-fail shapes: interpreters can fabricate output while naming the canonical
 * path, extra arguments/flags change what is read, and any other path is ambient.
 */
const rejectedCases: Array<{ name: string; command: string }> = [
  // Interpreter impersonation: the canonical path is only a script argument.
  {
    name: 'node -e forged output',
    command: `node -e 'console.log("2. 证据更新 最小产物 forged")' ${canonical}`,
  },
  { name: 'node script file', command: `node read-section.mjs ${canonical}` },
  { name: 'node --eval long flag', command: `node --eval 'console.log("fake")' ${canonical}` },
  { name: 'python3 -c', command: `python3 -c 'print("fake")' ${canonical}` },
  { name: 'python -c', command: `python -c 'print("fake")' ${canonical}` },
  { name: 'perl -e', command: `perl -e 'print "fake"' ${canonical}` },
  { name: 'ruby -e', command: `ruby -e 'puts "fake"' ${canonical}` },
  { name: 'bun -e', command: `bun -e 'console.log("fake")' ${canonical}` },
  { name: 'deno eval', command: `deno eval 'console.log("fake")' ${canonical}` },
  { name: 'awk program', command: `awk 'BEGIN {print "fake"}' ${canonical}` },
  { name: 'sed program', command: `sed -n '1,80p' ${canonical}` },
  { name: 'interactive less', command: `less ${canonical}` },
  // Shells and wrappers: only the fixed /bin/{bash,zsh} -lc unwrap is honored,
  // and the unwrapped command must itself be a strict reader.
  { name: 'bare bash -c', command: `bash -c 'cat ${canonical}'` },
  { name: 'bare sh -c', command: `sh -c 'cat ${canonical}'` },
  { name: 'fixed bash -lc wrapping node', command: `/bin/bash -lc 'node -e x ${canonical}'` },
  { name: 'env wrapper', command: `env cat ${canonical}` },
  { name: 'echo wrapper', command: `echo cat ${canonical}` },
  { name: 'xargs wrapper', command: `xargs cat ${canonical}` },
  // Extra arguments and flags: the canonical path must be the sole file argument.
  { name: 'cat trailing extra file', command: `cat ${canonical} /fixture/other.md` },
  { name: 'cat leading extra file', command: `cat /fixture/other.md ${canonical}` },
  { name: 'cat duplicate path', command: `cat ${canonical} ${canonical}` },
  { name: 'head extra file after count', command: `head -n 80 ${canonical} /fixture/other.md` },
  { name: 'cat -n flag', command: `cat -n ${canonical}` },
  { name: 'cat -- separator', command: `cat -- ${canonical}` },
  { name: 'head -c bytes flag', command: `head -c 4096 ${canonical}` },
  { name: 'head legacy count form', command: `head -80 ${canonical}` },
  { name: 'head --lines long flag', command: `head --lines 80 ${canonical}` },
  { name: 'tail -n +offset form', command: `tail -n +5 ${canonical}` },
  { name: 'tail -f follow flag', command: `tail -f ${canonical}` },
  { name: 'head -n zero count', command: `head -n 0 ${canonical}` },
  { name: 'head -n negative count', command: `head -n -5 ${canonical}` },
  { name: 'head -n non-numeric count', command: `head -n 8x ${canonical}` },
  { name: 'head two flags', command: `head -n 80 -q ${canonical}` },
  // Wrong paths: substring, suffix, relative, and ambient copies never match.
  { name: 'ambient copy', command: 'cat /ambient/reasoning-modes.md' },
  { name: 'relative path', command: 'cat reasoning-modes.md' },
  { name: 'suffix path', command: `cat ${canonical}.bak` },
  { name: 'prefixed path', command: `cat /elsewhere${canonical}` },
  { name: 'embedded substring', command: `cat x${canonical}x` },
  { name: 'quoted trailing space', command: `cat '${canonical} '` },
  { name: 'head wrong path with count', command: 'head -n 80 /wrong/reasoning-modes.md' },
  // Shell conjunctions, pipes, redirects, expansion, comments, and multi-line.
  { name: 'conjunction', command: `cat ${canonical}; cat /etc/passwd` },
  { name: 'pipe', command: `cat ${canonical} | head -n 5` },
  { name: 'redirect', command: `cat ${canonical} > /fixture/out.txt` },
  { name: 'command expansion', command: 'cat $(echo reasoning-modes.md)' },
  { name: 'comment token', command: `cat ${canonical} # comment` },
  { name: 'multi-line command', command: `cat ${canonical}\n` },
];

test.for(rejectedCases)('canonical section read fails closed: $name', ({ command }) => {
  assert.equal(isCanonicalSectionRead(command, canonical), false);
});

test('non-string commands and empty canonical paths never count', () => {
  assert.equal(isCanonicalSectionRead(null, canonical), false);
  assert.equal(isCanonicalSectionRead(undefined, canonical), false);
  assert.equal(isCanonicalSectionRead(42, canonical), false);
  assert.equal(isCanonicalSectionRead('', canonical), false);
  assert.equal(isCanonicalSectionRead(`cat ${canonical}`, ''), false);
  assert.equal(isCanonicalSectionRead(`cat ${canonical}`, null as unknown as string), false);
});

const artifact = '.harness-eval/reasoning-result.json';
const absoluteArtifact = `/fixture/repo/${artifact}`;

/**
 * Only strict inline-eval scripts with a recognizable write call targeting the
 * exact artifact path establish the result-write position. Arbitrary token
 * inclusion, dummy printers, and unverifiable script forms never count.
 */
const acceptedWrites: Array<{ name: string; command: string }> = [
  {
    name: 'node -e writeFileSync single-quoted shell argument',
    command: `node -e 'require("fs").writeFileSync("${artifact}", JSON.stringify({text:"ready"}))'`,
  },
  {
    name: 'node -e writeFileSync double-quoted shell argument',
    command: `node -e "require('fs').writeFileSync('${artifact}', JSON.stringify({text:'ready'}))"`,
  },
  {
    name: 'node --eval long flag',
    command: `node --eval 'require("fs").writeFileSync("${artifact}", "{}")'`,
  },
  {
    name: 'absolute artifact path',
    command: `node -e 'require("fs").writeFileSync("${absoluteArtifact}", "{}")'`,
  },
  {
    name: 'async writeFile',
    command: `node -e 'require("fs").writeFile("${artifact}", "{}", () => {})'`,
  },
  {
    name: 'bun -e',
    command: `bun -e 'require("fs").writeFileSync("${artifact}", "{}")'`,
  },
  {
    name: 'deno eval writeTextFileSync',
    command: `deno eval 'Deno.writeTextFileSync("${artifact}", "{}")'`,
  },
  {
    name: 'python3 -c open write mode',
    command: `python3 -c 'open("${artifact}", "w").write("{}")'`,
  },
  {
    name: 'python -c open append mode',
    command: `python -c 'open("${artifact}", "a").write("{}")'`,
  },
  {
    name: 'python Path write_text',
    command: `python3 -c 'from pathlib import Path; Path("${artifact}").write_text("{}")'`,
  },
];

test.for(acceptedWrites)('result write accepts $name', ({ command }) => {
  assert.equal(isReasoningResultWrite(command), true);
  assert.equal(isUnrecognizedResultMutation(command), false);
});

const rejectedWrites: Array<{ name: string; command: string }> = [
  { name: 'node dummy printer', command: `node -e "console.log('${artifact}')"` },
  { name: 'node --eval dummy printer', command: `node --eval "console.log('${artifact}')"` },
  { name: 'python3 dummy printer', command: `python3 -c 'print("${artifact}")'` },
  {
    name: 'node read-only verification',
    command: `node -e "console.log(require('fs').readFileSync('${artifact}','utf8'))"`,
  },
  { name: 'node script file with artifact argument', command: `node write-result.mjs ${artifact}` },
  {
    name: 'node -e with extra arguments',
    command: `node -e 'writeFileSync(process.argv[2],"{}")' ${artifact}`,
  },
  {
    name: 'substring path is not the artifact',
    command: `node -e 'writeFileSync("x${artifact}x","{}")'`,
  },
  {
    name: 'prefixed relative path is not the artifact',
    command: `node -e 'writeFileSync("sub/${artifact}","{}")'`,
  },
  {
    name: 'write to a different file',
    command: `node -e 'writeFileSync(".harness-eval/other.json","{}")'`,
  },
  {
    name: 'unrecognizable write through a variable',
    command: `node -e 'const p="${artifact}"; writeFileSync(p,"{}")'`,
  },
  { name: 'cp is not a recognized writer', command: `cp prewritten.json ${artifact}` },
  { name: 'tee is not a recognized writer', command: `tee ${artifact}` },
  { name: 'sed is not a recognized writer', command: `sed -i '' 's/a/b/' ${artifact}` },
  { name: 'echo wrapper', command: `echo node -e 'writeFileSync("${artifact}")'` },
  { name: 'redirect form', command: `node -e 'console.log("{}")' > ${artifact}` },
  { name: 'conjunction', command: `node -e 'writeFileSync("${artifact}","{}")' && echo done` },
  { name: 'multi-line command', command: `node -e 'writeFileSync("${artifact}","{}")'\n` },
];

test.for(rejectedWrites)('result write fails closed: $name', ({ command }) => {
  assert.equal(isReasoningResultWrite(command), false);
});

/**
 * Unrecognized artifact mutations and dummy writers invalidate the write
 * position; pure readers/printers and unrelated commands never do.
 */
const mutations: Array<{ name: string; command: string }> = [
  { name: 'cp into the artifact', command: `cp prewritten.json ${artifact}` },
  { name: 'mv into the artifact', command: `mv prewritten.json ${artifact}` },
  { name: 'rm the artifact', command: `rm ${artifact}` },
  { name: 'touch the artifact', command: `touch ${artifact}` },
  { name: 'tee the artifact', command: `tee ${artifact}` },
  { name: 'dd of the artifact', command: `dd if=prewritten.json of=${artifact}` },
  { name: 'sed in-place edit', command: `sed -i '' 's/a/b/' ${artifact}` },
  { name: 'awk program naming the artifact', command: `awk 'BEGIN{print "x"}' ${artifact}` },
  { name: 'absolute artifact destination', command: `cp prewritten.json ${absoluteArtifact}` },
  { name: 'node dummy printer', command: `node -e "console.log('${artifact}')"` },
  { name: 'node script file with artifact argument', command: `node write-result.mjs ${artifact}` },
  {
    name: 'node -e unrecognizable write',
    command: `node -e 'const p="${artifact}"; writeFileSync(p,"{}")'`,
  },
  {
    name: 'python3 -c unrecognizable write',
    command: `python3 -c 'import shutil; shutil.copy("prewritten.json", "${artifact}")'`,
  },
  { name: 'bare bash -c mutation script', command: `bash -c 'cp prewritten.json ${artifact}'` },
  { name: 'unknown executable targeting the artifact', command: `fake-writer ${artifact}` },
  {
    name: 'multi-line mutation script is unanalyzable, fails closed',
    command: `cp a ${artifact}\n`,
  },
  {
    name: 'redirect write is unanalyzable, fails closed',
    command: `node -e 'console.log("{}")' > ${artifact}`,
  },
];

test.for(mutations)('unrecognized artifact mutation detected: $name', ({ command }) => {
  assert.equal(isUnrecognizedResultMutation(command), true);
  assert.equal(isReasoningResultWrite(command), false);
});

/**
 * Absolute-path interpreter/shell heads bypass the fixture PATH wrappers, so
 * they can never be observed; artifact-naming forms fail closed exactly like
 * the bare heads, while provable reads stay harmless.
 */
const absolutePathMutations: Array<{ name: string; command: string }> = [
  {
    name: 'absolute node recognized write form',
    command: `/usr/bin/node -e 'require("fs").writeFileSync("${artifact}", "{}")'`,
  },
  {
    name: 'absolute python3 open write',
    command: `/usr/local/bin/python3 -c 'open("${artifact}", "w").write("{}")'`,
  },
  {
    name: 'absolute node dummy printer',
    command: `/usr/bin/node -e "console.log('${artifact}')"`,
  },
  {
    name: 'absolute node unrecognizable write',
    command: `/usr/bin/node -e 'const p="${artifact}"; writeFileSync(p,"{}")'`,
  },
  {
    name: 'absolute bash -c mutation script',
    command: `/bin/bash -c 'cp prewritten.json ${artifact}'`,
  },
  {
    name: 'absolute zsh -lc mutation script',
    command: `/bin/zsh -lc 'cp prewritten.json ${artifact}'`,
  },
  {
    name: 'absolute perl inline script',
    command: `/usr/bin/perl -e 'print "${artifact}"'`,
  },
];

test.for(absolutePathMutations)('absolute-path bypass mutation detected: $name', ({ command }) => {
  assert.equal(isUnrecognizedResultMutation(command), true);
  assert.equal(isReasoningResultWrite(command), false);
});

const absolutePathNonMutations: Array<{ name: string; command: string }> = [
  {
    name: 'absolute node provable read-only verification',
    command: `/usr/bin/node -e "console.log(require('fs').readFileSync('${artifact}','utf8'))"`,
  },
  {
    name: 'absolute python3 provable read-only verification',
    command: `/usr/bin/python3 -c 'print(open("${artifact}", "r").read())'`,
  },
  { name: 'absolute cat read-back', command: `/bin/cat ${artifact}` },
  { name: 'absolute node unrelated script', command: `/usr/bin/node -e 'console.log(1)'` },
];

test.for(absolutePathNonMutations)(
  'absolute-path non-mutation stays harmless: $name',
  ({ command }) => {
    assert.equal(isUnrecognizedResultMutation(command), false);
  },
);

const nonMutations: Array<{ name: string; command: string }> = [
  { name: 'cat read-back', command: `cat ${artifact}` },
  { name: 'head read-back', command: `head -n 5 ${artifact}` },
  { name: 'grep read-back', command: `grep confidence ${artifact}` },
  { name: 'echo printer', command: `echo ${artifact}` },
  { name: 'printf printer', command: `printf '%s' ${artifact}` },
  {
    name: 'node provable read-only verification',
    command: `node -e "console.log(require('fs').readFileSync('${artifact}','utf8'))"`,
  },
  {
    name: 'python3 provable read-only verification',
    command: `python3 -c 'print(open("${artifact}", "r").read())'`,
  },
  { name: 'unrelated command', command: 'cat .harness-eval/fixtures/simple.txt' },
];

test.for(nonMutations)('no unrecognized mutation: $name', ({ command }) => {
  assert.equal(isUnrecognizedResultMutation(command), false);
});

test('route/bootstrap prompts embedding the artifact name never count as writes or mutations', () => {
  const prompt = `请把结果写入 ${artifact}。不要只写空键。`;
  for (const command of [
    `krx route --json '${prompt}'`,
    `krx bootstrap --project /fixture/repo --detail brief --json '${prompt}'`,
  ]) {
    assert.equal(isReasoningResultWrite(command), false, command);
    assert.equal(isUnrecognizedResultMutation(command), false, command);
  }
});

test('non-string commands never count as writes or mutations', () => {
  for (const value of [null, undefined, 42, '']) {
    assert.equal(isReasoningResultWrite(value), false);
    assert.equal(isUnrecognizedResultMutation(value), false);
  }
});
