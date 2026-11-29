import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');

function read(relativePath: string): string {
  return readFileSync(join(root, relativePath), 'utf8');
}

test('memory contracts own schema 2 writes and explicit storage recovery', () => {
  const reference = read('template/skills/krx-harness/docs/references/memory-contracts.md');
  assert.match(reference, /prepared → body-replaced → metadata-committed → committed/);
  assert.match(reference, /提交前故障回滚、提交后故障 roll-forward/);
  assert.match(reference, /memory recover --operation <id>/);
  assert.match(reference, /没有通用 repair\/clean/);
  assert.match(reference, /unknown、ownerless.*保持 `inconclusive`/s);
  assert.match(
    reference,
    /active lock 直接拒绝，stale\s+lock 只能由同一 typed lock acquisition 回收/,
  );
});

test('CLI architecture defers storage recovery details to the Memory owner', () => {
  const architecture = read('template/skills/krx-harness/docs/core/harness-cli-architecture.md');
  assert.match(architecture, /schema 2 的 SQLite 元数据 \+ Markdown 正文/);
  assert.match(architecture, /对应 owner 的显式存储恢复流程/);
  assert.match(architecture, /本文件不复制这些字段和状态机/);
  assert.match(architecture, /真实宿主投递仍是 not-measured/);
});

test('runtime CLI documents bounded diagnosis and operation-bound recovery', () => {
  const runtimeCli = read('apps/docs/site/zh/reference/runtime-cli.md');
  assert.match(runtimeCli, /`memory check` 零写入校验受管布局/);
  assert.match(runtimeCli, /`memory recover --operation <id>`/);
  assert.match(runtimeCli, /旧 `memory repair` 命令已移除/);
  assert.match(runtimeCli, /没有通用 `clean`/);
  assert.match(runtimeCli, /unknown、ownerless.*保持 `inconclusive`/s);
  assert.match(runtimeCli, /active locks 会拒绝操作/);
});

test('llms.txt keeps recovery operation-bound and rejects generic repair', () => {
  const llms = read('llms.txt');
  assert.match(llms, /`memory recover --operation <id>`/);
  assert.match(llms, /no generic repair or clean/);
  assert.match(llms, /PreCompact\/SessionEnd/);
});
