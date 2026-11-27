---
title: Harness CLI Contracts
type: harness-reference
status: active
updated: 2026-11-21
owner: harness-cli-architecture
---

# Harness CLI Contracts

这是低频参考，不是每次任务的启动 Prompt。只有实现、调试或审计 Harness CLI 时才加载；当前任务的权限和
Memory 语义仍以 Core、playbook 和对应 owner 文档为准。

## 源码归属

| 问题 | 首先检查 |
| --- | --- |
| 外层安装、Adapter、staging、备份、恢复 | `packages/cli/src/` |
| 内层命令注册与参数 | `packages/harness/src/cli.ts`、`packages/harness/src/program/` |
| 用例命令 | `packages/harness/src/commands/` |
| 可复用领域原语 | `packages/harness/src/lib/` |
| Runtime 路径、身份和环境 | `packages/harness/src/runtime.ts` |
| 分发入口 | 全局 `harnessmith`；同包的根 `dist/harness.mjs` 为内部 bundled Runtime，不分发进 skill |

`packages/cli` 是外层 Adapter，不是通用 Memory/Task 实现的 owner。`dist/` 是生成物，不手工编辑。

## Schema 与 Runtime 身份

- version --json 返回 harnessVersion、schemaVersion、memorySchemaVersion 和 Node 契约；当前兼容值为 schemaVersion: 3、memorySchemaVersion: 1、node: >=22.20.0。未知 schema 必须 fail closed。
- Runtime 只从当前 npm 包内的 `dist/harness.mjs` 启动，以根 package manifest 与包内 skill manifest 的组合结构证明 standalone 身份；不读取安装记录或 install-context.json，不依赖 source-tree 文件位置字面值。
- personal、memory、state 与 repository paths 只由当前环境变量或 `~/.harnessmith` 默认位置决定；旧安装上下文不能改变路径。
- 任何写入命令先做 Runtime identity、SafePath、领域 schema 和 owner 状态校验；只读命令不得借此获得写入资格。

## 命令与输出

- bootstrap --project <path> --detail brief|full [--intent <intent>] --json [query...] 只读地汇总项目与 Memory 启动信息；
  brief 是默认边界，不能把省略或截断解释为不存在。带 query 时在同一命令内完成文档路由：`route.load` 为按序读取的绝对路径，
  `route.ask` 非空表示 unmatched、歧义或 required topic 被预算省略，必须先提问；不带 query 时 `route` 为 `null`。
  `skill` 字段指向已安装的 `SKILL.md`。
- health --project <path> --json 聚合 Runtime、installation、global memory、audit 和可选 project memory；
  healthy 只由 failed check 决定，audit 未配置是允许状态，warning 不是 failed。doctor 偏环境/入口可用性，
  validate 偏安装、内容、schema 与项目接入。
- 预期无结果、歧义、非法输入、身份失败和执行失败必须保持可区分；不要用后续命令的成功码覆盖前一条失败。

- 参数、退出码和 JSON 错误以 `--help`、源码和测试的当前实现为准；文档中的示例不是事实源。
- 项目定位有三种形态，不可互换：`bootstrap`、`health`、`task *` 用 `--project <path>`；读写 Memory 的
  `memory *` 用位置参数 `<scope>`（`.` 为当前项目）；`memory evaluate-capture`、`discover-candidates` 是不触盘的
  纯函数，两者都不接受。
- `route`/`explain` 只读 manifest，不读取正文；报告区分 `rawQuery`、`normalizedQuery`、playbook、supporting
  topic、required topic 与 deferred reference。
- required topic 与 supporting topic 各有最多四个的独立预算；required 超出时列入 `omittedRequiredTopics` 并返回非零，可选 topic 与 reference 的省略只表示延迟加载。
- 任何会写入托管状态的命令都必须经过 owning store/transaction、SafePath、锁、原子写和结果校验。

## 项目 Memory Bundle 与身份关联

- `backup export <project> --output <new-directory>` 创建目录型 `harnessmith-project-backup`；默认选择 distilled、合法归档和 active Task transfer brief，不包含原始 inputs/sessions/evidence、core、索引、锁、凭据或 active Task ledger。`--profile full` 还必须同时提供 `--include-sensitive` 才能选择原始历史。
- `backup inspect <bundle>` 只读校验 manifest schema、资源全集、普通文件身份、路径碰撞、逐文件 digest 和 bundle digest，不初始化 state 或 Memory。
- `backup restore <bundle> --project <path>` 默认只生成本地 proposal；apply 必须同时提供同一个 `--proposal <id> --yes`，并在锁内重新 inspect 与计算目标。内容或身份冲突、目标 drift、未知 schema、非法路径和 digest 篡改全部 fail closed。
- active Task 只通过 transfer brief 恢复：新 Task 使用不同 ID，所有 acceptance 为 pending、evidence 为空，旧 ledger/evidence 不支持完成。正文、归档、新 Task progress 与 core 由同一个 `writeValidated` 事务提交；幂等重放需要匹配设备本地 restore journal 与未变化的目标内容。
- `project list/status` 只读本机 binding；`project bind <projectId>` 只能显式绑定已知身份。`project reconcile --roots <paths...>` 对指定 roots 做有界发现，只有唯一 remote 候选进入 apply，未命中和多候选保持未关联。apply 仍需成对的 proposalId 与 yes。
- projectId 是 Memory 关联身份，workspaceId 是具体 checkout 的执行实例，二者都不替代 `projectRoot + HEAD + workspaceDigest + scopeDigest` 的验收新鲜度。绝对路径 binding、registry、restore journal 和索引只写 per-device state，不能进入 bundle 或共享正文。
- `backup remote set <url> --project <path>` 只写设备级 Git remote 配置，不开启上传；`backup enable` 逐项目启用，`--profile full` 必须同时提供 `--include-sensitive`。`backup disable` 停止上传但不删除本地或远端历史。
- `backup run` 在 Memory 锁内生成一致快照、锁外 inspect 与执行有界 Git 操作，只普通 push `devices/<deviceId>/main`，non-fast-forward、离线和 secret 校验失败均不得覆盖本地或远端内容。`backup status` 不联网，重算 sourceDigest 并报告 drift、lastAttempt 和 lastSuccess。
- 成功的受控写命令在释放 Memory 锁后 best-effort 触发已启用备份，失败不改变主命令退出码或本地内容；`backup` 命令和只读命令不触发。`backup restore --from <url> --device <id>` 只物化不可变 bundle 并完整 inspect，之后仍走 proposal/apply 与新 Task transfer。
- legacy 项目与旧 backup binding 默认仍读 `<project>/.agent-docs`。`project store init` 只初始化独立 central store；`project migrate` 使用 proposal、staging digest、锁内复核和 create-only 发布，保留 legacy 树，central 不可用或 projection 漂移均 conflict。rollback 仅在 central 未漂移时切回。
- `project move` 重绑定 checkout 并 rebase Task，旧 evidence 原文/cwd 不改，active Task 的 passed 变 inconclusive。`project projection create/remove` 必须显式 `--yes` 并匹配本机 record、projectId/storeId/target；普通 symlink 不因此获得豁免。
- `backup sync <bundle> --project <path>` 仅对 typed durable finding/experience 生成 pull-only proposal；staging、base、项目身份、路径、secret 与 digest 全部复检。apply 必须同一 proposal+yes，在锁内重算并一次 writeValidated，默认不改 core；冲突整项目拒绝，删除互不传播，pre-image/journal 保存在 per-device state。
- 当前只实现 Git BackupProvider。`harnessmith-project-backup`、manifest、sourceDigest、bundleDigest 和 restore proposal 保持 provider-neutral；未来其他存储方式须先通过独立 ADR，再新增实现，不在当前 CLI 或 npm exports 中预留未经实现的入口。

## 搜索与索引

- auto 只有在 index format、backend、analyzer、ICU、policy、scope 和源文件 identity 全部有效时使用全文索引，
  否则回退有界扫描；fulltext 在同一条件不满足时 fail closed；scan 强制扫描。
- 只有显式 --refresh-index 写入可重建缓存；它不能与 --mode scan 组合。索引位于
  state/search/<scope-hash>/index-v1.json，以锁、原子替换和 0600 保护，正文不存入倒排索引。
- provenance 必须保留 source、trust、path、line、retrieval、scanTruncated、预算、统计和跳过原因；扫描截断时
  未命中只能是 inconclusive。MiniSearch、tokenizer、字段权重和 benchmark 证据见 search-and-benchmarks.md。

## Payload-file

自由文本先由宿主的非 shell 文件能力写入 task-scoped 绝对 JSON，再以 `--payload-file` 传入独立 CLI 进程。
CLI 依次校验文件身份、schema、目标身份和领域条件；禁止把不可信文本放入 shell 参数、重定向或命令替换。

`capture-input` 的 JSON payload 必须使用 `sourceRefs`（复数命名）；不得使用 `sourceRef`。`source` 只接受
`chat`、`file`、`meeting`、`link`、`other`。

`--consume-payload-file` 只有在领域命令成功且托管结果完成校验后才删除文件。读取成功、schema 通过或部分
写入失败都不代表消费成功；失败时保留文件，重试按 owner 文档生成新 payload 路径。

audit record 是 host-supplied、Host-neutral 的显式事件入口，不是自动 Host hook。它只接受固定元数据：
trace、canonical UTC timestamp、operation/action、policy、duration、outcome、artifact digests，以及可选的
token/cost/error 字段；拒绝原始 prompt、输出、tool arguments、未知字段和 secret。事件写入 state/audit/，
不参与 managed checksum，也不成为 Memory、项目事实或权限来源。list/summary/maintain 只读；archive 默认
proposal，只有显式 --apply 才移动日文件。

## Task evidence 与验收

`task verify` 只产生绑定记录时 HEAD、workspace、scope、task 和 criterion 的机械 evidence，不理解自由文本
criterion，也不证明语义相关性；精确字段、执行与路径边界、预算、验收门禁和 Replay 状态机由
[task-and-replay-contracts](task-and-replay-contracts.md) 独占，本文件不复制。

## Memory 与 Repository Map 入口

- memory evaluate-capture 是只读资格判断；memory migrate 默认 proposal，显式 apply 才写入；memory repair 的
  分阶段协议、分类与 backup/recovery 边界由 memory-contracts.md 独占，本文件不复制。
- repository-map 把 personal canonical YAML、generated Markdown 和 runtime verification state 分离；
  check/maintain 默认只读，render --write、内置 discover ... --apply 和 verify --record 才写入。
  schema、命令、预算和迁移见 repository-map-contracts.md。
- memory、task、repository-map 的领域状态机由各自 owner 文档拥有；本文件只定义跨命令的身份、payload、
  证据和失败边界，不复制完整专题流程。

## 安装、回滚与恢复

外层 Adapter 只向宿主写入普通 instruction files，并写入 `schemaVersion: 3` 单份当前 record；旧 Hub、
pre-hub Runtime 树、symbolic-link 布局与历史 record 链没有读取或迁移路径。路径 containment 与用户文件保护
仍然必需，每次 install/restore/uninstall 只保留一个文件回滚事务。任何 rollback、恢复或清理失败都必须保留并
报告精确 recovery path，不能声称整体已回滚或已清理。Host 文件与 `skills` 管理的 skill 是独立事务；后者失败
要明确报告部分完成，不能谎称跨 owner 原子回滚。personal overlay、state 与 Memory 位于受管输出之外，升级和
卸载不得覆盖或删除用户正文和用户旧数据。

临时 workspace 必须带 owner、purpose、创建时间和 lifecycle marker；成功与普通失败统一 disposer 清理，只有明确
recovery 需要才保留。历史维护先运行仓库 temp:scan dry-run；未知目录、活动 lock/proof 和 recovery 引用不进入
自动删除路径。

## 常用诊断路径

- 安装与宿主边界：`packages/cli/src/adapters/`、`packages/cli/src/installation/`。
- 内层参数/帮助：`packages/harness/src/cli.ts`、`packages/harness/src/program/`。
- 初始化：`packages/harness/src/commands/init.ts`。
- Memory：`packages/harness/src/commands/memory/`、`packages/harness/src/lib/memory/`。
- 搜索：`packages/harness/src/commands/search/search.ts`、`packages/harness/src/lib/search/`。
- 路由：`packages/harness/src/commands/routing/route.ts`、`packages/harness/src/lib/documentation/`、`docs/manifest.yaml`。
- 健康检查：`packages/harness/src/commands/health/`、`packages/harness/src/lib/health/`。

## 验证入口

```bash
pnpm run test:harness
pnpm run check:docs
pnpm run preflight
```

端到端命令必须使用临时 `HARNESS_HOME`、`HARNESS_MEMORY_HOME` 和 `HARNESS_PERSONAL_HOME`，不要修改真实全局目录。
