---
title: Harness CLI Contracts
type: harness-reference
status: active
updated: 2026-12-03
owner: harness-cli-architecture
---

# Harness CLI Contracts

这是低频参考，不是每次任务的启动 Prompt。只有实现、调试或审计 Harness CLI 时才加载；当前任务的权限和
Memory 语义仍以 Core、playbook 和对应 owner 文档为准。

## 源码归属

| 问题 | 首先检查 |
| --- | --- |
| 外层安装、Adapter、staging、备份、恢复 | `packages/cli/src/` |
| 内层命令注册与参数 | `packages/krx/src/cli.ts`、`packages/krx/src/program/` |
| 用例命令 | `packages/krx/src/commands/` |
| 可复用领域原语 | `packages/krx/src/lib/` |
| Runtime 路径、身份和环境 | `packages/krx/src/runtime.ts` |
| 分发入口 | 全局 `kyrbis`（外层安装器）与 `krx`（Runtime）；同包的根 `dist/krx.mjs` 为内部 bundled Runtime，不分发进 skill |

`packages/cli` 是外层 Adapter，不是通用 Memory/Task 实现的 owner。`dist/` 是生成物，不手工编辑。

## Schema 与 Runtime 身份

- version --json 返回 harnessVersion、schemaVersion、memorySchemaVersion 和 Node 契约；当前兼容值为 schemaVersion: 4、memorySchemaVersion: 2、node: >=22.20.0。未知 schema 必须 fail closed。`krx --version` 报告 Runtime harnessVersion；npm 包版本由 `kyrbis --version` 报告。
- Runtime 只从当前 npm 包内的 `dist/krx.mjs` 启动，以根 package manifest 与包内 skill manifest 的组合结构证明 standalone 身份；不读取安装记录或 install-context.json，不依赖 source-tree 文件位置字面值。
- personal、memory、state 与 repository paths 只由当前环境变量或 `~/.kyrbis` 默认位置决定；旧安装上下文不能改变路径。
- 任何写入命令先做 Runtime identity、SafePath、领域 schema 和 owner 状态校验；只读命令不得借此获得写入资格。

## 命令与输出

- bootstrap --project <path> --detail brief|full [--intent <intent>] --json [query...] 只读地汇总项目与 Memory 启动信息；
  brief 是默认边界（version 3：projectSummary/taskSummaries，32 KiB/400 行硬输出预算，full 为独立有界诊断路径），
  不能把省略或截断解释为不存在。带 query 时在同一命令内完成文档路由：`route.load` 为按序读取的绝对路径，
  `route.ask` 非空表示 unmatched、歧义或 required topic 被预算省略，必须先提问；不带 query 时 `route` 为 `null`。
  `skill` 字段指向已安装的 `SKILL.md`。
- health --project <path> --json 聚合 Runtime、installation、global memory、audit 和可选 project memory；
  healthy 只由 failed check 决定，audit 未配置是允许状态，warning 不是 failed。doctor 偏环境/入口可用性，
  validate 偏安装、内容、schema 与项目接入。
- 预期无结果、歧义、非法输入、身份失败和执行失败必须保持可区分；不要用后续命令的成功码覆盖前一条失败。
- 关键可审计命令（bootstrap、tools select、memory capture/capture-handoff/supersede/archive/promote、task verify 等）
  必须各自独立成一条命令执行：不用 `;`/`&&`/管道串联，也不包进 shell 替换或复合命令，使每条命令的 argv、退出码与
  JSON 输出都能被独立核验。

- 参数、退出码和 JSON 错误以 `--help`、源码和测试的当前实现为准；文档中的示例不是事实源。
- 项目定位有三种形态，不可互换：`bootstrap`、`health`、`task *` 用 `--project <path>`；读写 Memory 的
  `memory *` 用位置参数 `<scope>`（`.` 为当前项目）或统一 `--global` / `--project <path>`。省略位置参数
  （Commander 默认 undefined）不等于显式 `.`：只有省略形态可与 flag 组合，显式 `.`（或任何路径）与
  `--global`/`--project` 同用是 CLI_USAGE，不得改写为 flag 指定的 root。字面 `project` 不是可用 scope
  （`shared-write` 只接受 `--global`）；`memory evaluate-capture`、`discover-candidates` 是不触盘的纯函数，两者都不接受。
- `route`/`explain` 只读 manifest，不读取正文；报告区分 `rawQuery`、`normalizedQuery`、playbook、supporting
  topic、required topic 与 deferred reference。
- required topic 与 supporting topic 各有最多四个的独立预算；required 超出时列入 `omittedRequiredTopics` 并返回非零（当前 manifest 只有一个 required owner，该分支为保留位），可选 topic 与 reference 的省略只表示延迟加载。
- 任何会写入托管状态的命令都必须经过 owning store/transaction、SafePath、锁、原子写和结果校验。

## 本地工具目录与 inventory

- `tools list [--all] [--limit <n>]` 只读当前 profile 的 inventory；默认只列 detected/verified，`--all` 才包含 missing、degraded、blocked、unknown。
- `tools select <capability> [--limit 1..10]` 只读本机已确认记录，输出少量可用候选，不执行任何探测。没有匹配时返回 `discovery-required`、`matches: []` 和不带 `--apply` 的刷新命令，**不会把默认 catalog 中的名字谎称为已安装，也不把状态写入设为默认下一步**。
- `tools check [capability]` 只执行当前证据探测并输出报告，不写 state；`tools refresh [capability]` 生成同样的 `changes`，但只有显式 `--apply` 才执行 reconcile。`check`、`list`、`select` 和无 `--apply` 的 `refresh` 均只读。
- `tools record <id> --capabilities <ids...> --status detected|verified|missing|degraded [--command <cmd>] [--kind <kind>] [--scope machine|project|host]` 显式登记 Agent/用户观察或额外发现的工具。未知候选保持 `tier: unranked`；手工记录不会把它升级为官方候选或 Runtime 实证。
- `machine` 记录只匹配当前 executionId/OS，`project` 记录只匹配当前项目根 SHA-256 派生的 16 位 local ID，`host` 还区分 host/project。选用的是匹配 scope 的活跃记录，不能因为同 ID 在另一个 scope 缺失就否定一个当前可用实例。
- inventory 位于 `state/tools/inventory.yaml`，schemaVersion 只接受 1，字段为 schema 定义的记录数组。检测时间、scope、tier、非敏感 invocation 和 evidence source 会持久化；不存完整 PATH、token、cookie、Authorization、secret/env、连接串、原始工具输出或绝对 home 路径。
- 默认 catalog 在 Runtime 内按 capability 加载并已通过校验，不要求 Agent 直接阅读整份 YAML。`check/refresh` 的公开结果是受限数组与 `truncated` 标记；`select` 待发现候选也最多 3 条。完整 note/官方来源只在维护者与必要的单项推荐中使用，不注入通用上下文。
- 机器 CLI 使用 `which-command` 在可信 cwd 探测 PATH，不执行工具的自定义参数，不 source shell、登录、安装、启动服务或 ping 远程 endpoint。项目声明只从已绑定的 `package.json` 等当前根 manifest 读取，`detected` 不意味着依赖已经安装到 store、脚本可运行或项目类型/服务可用。
- MCP/skills/applications/providers/apiTools 只接受 `--evidence <path>` 的受限 JSON，且必须同时给 `--host <id>`。可含各渠道字符串数组与可选布尔 `authorizedRuntime`，拒绝未知 key、secret 或错误类型。无 evidence 的 host 渠道为 `unknown`，不能推断消失或拒绝；只有实际 advertised 且 runtime=false 才可记 `blocked`。
- reconcile 只修改同 `id + scopeKey` 的记录，保留其他 profile 和 capabilities 并集；本次重新检测为 `missing` 会覆盖旧可用状态，重新出现则从 missing/degraded 变为 detected。只有用户证据或显式 record 才升级为 verified；不存在 `unknown` 写入覆盖既有证据的路径。
- 写前通过 Runtime identity、SafePath、Ajv、secret、重复 ID/scope、输入预算检查，再用 coordination lock + exclusive directory lock + atomic write 更新并回读。不支持 schema、损坏 YAML、未知字段和并发冲突必须 fail closed，绝不静默替换旧清单。安装、升级、MCP client 配置启动和远程写不在这些命令职责内。
- capability 可提供 `evidenceOrder`；先完成项目锁定依赖/源码/脚本检查，再按该顺序和 P1 → P2 → P3 缩小探测。确认更高质量事实已覆盖 claim 即可停止，不完整扫描不代表工具不存在。
- `commands` 是同一产品的可替代命令，任一项即可；`requiredCommands` 是必须另行满足的依赖。`packages` 是一组目标依赖，`requiredPackages` 全部必需；两组不得混用。`manifests` 只是声明位置，必须结合目标 package 精确匹配，不能用任意 `package.json` 代替目标能力。
- `commands`、manifest/package、`mcp`、`skills`、`applications`、`providers`、`apiTools` 分 channel 求值，默认是 OR；required 字段只在所属 channel 内追加 AND，不能用 Appium server CLI 越过目标 driver，或用通用 `curl` 代替指定 provider API。
- API 需要命中对应 provider、已授权的实际 endpoint/runtime、声明时的 apiTools schema 和实际 invocation channel。kind=runtime 的版本文件本身是待读取事实；kind=framework 仍要验证目标包及 runtime。应用清单只读，不启动应用、不请求 OS Automation/Accessibility 权限。
- PATH、应用、MCP 等探测限定当前授权目录、execution 和预算，不启动服务、不读 credential、不调用远程 API。声明或文件存在只产生 detected；本地 `--version`、`--help`、真实任务或显式记录才支持 verified，且厂商命令可能联网或改状态时不得作为通用探测。

## 项目 Memory Bundle 与身份关联

- `backup export <project> --output <new-directory>` 创建 create-only 的 schema 2 目录型 bundle：逐记录 canonical metadata JSON + Markdown 正文、manifest 与 deletion-controls。默认 durable profile；`--profile full` 还必须同时提供 `--include-sensitive` 才能选择敏感历史。bundle 永不含 SQLite/WAL/SHM、rowid、本机索引、capture events 或 verification。
- `backup export-global --output <new-directory>` 创建独立全局 bundle（shared findings；`--include-profile` 显式带入当前画像条目）。项目 backup 默认不包含全局数据。
- `backup inspect <bundle>` 只读校验 manifest schema、资源全集、普通文件身份、路径碰撞、逐文件 digest 和 bundle digest；缺失任一对应资源即失败，不初始化 state 或 Memory。
- `backup restore [bundle] --project <path>`（或 `--global`）默认只生成本地 proposal；apply 必须同时提供同一个 `--proposal <id> --yes`，并在锁内重新 inspect 与计算目标。内容或身份冲突、目标 drift、未知 schema、非法路径和 digest 篡改全部 fail closed。
- active Task 只通过 transfer 恢复：保留预绑定 verifier，但所有 acceptance 重置 pending、evidence 为空，并绑定新 projectId/workspaceId/baseline，旧 ledger/evidence 不支持完成。记录与正文经 `writeValidated` 提交；幂等重放需要匹配设备本地 restore journal 与未变化的目标内容。
- `project list/status` 只读本机 binding；`project bind <projectId>` 只能显式绑定已知身份。`project reconcile --roots <paths...>` 对指定 roots 做有界发现，只有唯一 remote 候选进入 apply，未命中和多候选保持未关联。apply 仍需成对的 proposalId 与 yes。
- projectId 是 Memory 关联身份，workspaceId 是具体 checkout 的执行实例，二者都不替代 `projectRoot + HEAD + workspaceDigest + scopeDigest` 的验收新鲜度。绝对路径 binding、registry、restore journal 和索引只写 per-device state，不能进入 bundle 或共享正文。
- `backup remote set <url> --project <path>` 只写设备级 Git remote 配置，不开启上传；`backup enable` 逐项目启用，`--profile full` 必须同时提供 `--include-sensitive`。`backup disable` 停止上传但不删除本地或远端历史。
- `backup run` 在 Memory 锁内生成一致快照、锁外 inspect 与执行有界 Git 操作，只普通 push `devices/<deviceId>/main`；只有 push 成功并确认 remoteCommit/bundleDigest 才推进 published base，non-fast-forward、离线、响应丢失和 secret 校验失败均不推进。`backup status` 不联网，重算 sourceDigest 并报告 drift、lastAttempt 和 lastSuccess。
- 成功的受控写命令在释放 Memory 锁后 best-effort 触发已启用备份，失败不改变主命令退出码或本地内容；`backup` 命令和只读命令不触发。`backup restore --from <url> --device <id>` 只物化不可变 bundle 并完整 inspect，之后仍走 proposal/apply 与新 Task transfer。
- 项目 Memory 只使用中央 projectMemoryStore 与 schema 2 binding；没有 legacy 布局、迁移命令或旧记录回退。初始化通过同一事务创建 binding、store manifest、project record 和 Memory 脚手架，已有 checkout `.agent-docs` 实体目录直接拒绝且不读取、不移动、不删除。`project store init` 只初始化共享 store manifest，central context 或 projection 冲突均禁止写入。
- `project move` 只重绑定中央项目的 checkout 并 rebase Task，旧 evidence 原文/cwd 不改，active Task 的 passed 变 inconclusive。`project projection create/remove` 必须显式 `--yes` 并匹配本机 record、projectId/storeId/target；普通 symlink 不因此获得豁免。
- `backup sync <bundle> --project <path>` 与 `backup sync-global <bundle>` 对 schema 2 portable records 生成 pull-only proposal；staging、base、项目身份、路径、secret 与 digest 全部复检。apply 必须同一 proposal+yes，按 base/local/remote 的可信 parentContentDigest + contentDigest 三方矩阵处理冲突（禁止 updatedAt last-write-wins 与字段级静默合并），deletion controls 独立 ingestion；`records-committed → base-committed` 分阶段 finalization，apply 后重建 Core、失效全文索引并置 unverified。冲突可明确返回 controls-applied/records-blocked，pre-image/journal 保存在 per-device state。
- `backup forget plan` 只读枚举目标正文、SQLite 行、画像 key、引用、索引/cache/staging/recovery、旧 bundle、restore 与 sync base 及不可清除副本；`backup forget apply --proposal <id> --yes` 才执行擦除，保留经授权的 tombstone 防复活。
- 当前只实现 Git BackupProvider。bundle、manifest、sourceDigest、bundleDigest 和 restore proposal 保持 provider-neutral；未来其他存储方式须先通过独立 ADR，再新增实现，不在当前 CLI 或 npm exports 中预留未经实现的入口。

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

经 `memory capture` 管线写入的记录必须使用 `sourceRefs`（复数命名）；不得使用 `sourceRef`。capture payload 的事件
`source` 只接受 `chat`、`tool`；顶层 `source` 只是审计自报字段，不参与授权。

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

- memory evaluate-capture 是只读资格判断；memory capture 是固定沉淀管线；`memory recover --operation <id>`
  只恢复一条有完整记录的存储操作；旧 `memory repair` 已移除。storage-init/recover 的分类与 backup/recovery
  边界由 memory-contracts.md 独占，本文件不复制。
- `host signal <scope>` 与 `replay verify/signal` 是确定性信号接收与只读 replay 分类；外层安装器的
  受管 hook 生命周期命令管理 PreCompact/SessionEnd receipt hooks。
  真实宿主投递保持 not-measured；字段与状态机由 task-and-replay-contracts.md 独占。
- repository-map 把 personal canonical YAML、generated Markdown 和 runtime verification state 分离；
  check/maintain 默认只读，render --write、内置 discover ... --apply 和 verify --record 才写入。
  schema、命令和预算见 repository-map-contracts.md。
- memory、task、repository-map 的领域状态机由各自 owner 文档拥有；本文件只定义跨命令的身份、payload、
  证据和失败边界，不复制完整专题流程。

## 安装、回滚与恢复

外层 Adapter 只向宿主写入普通 instruction files，并写入 `schemaVersion: 4` 单份当前 record；旧 Hub、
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
- 内层参数/帮助：`packages/krx/src/cli.ts`、`packages/krx/src/program/`。
- 初始化：`packages/krx/src/commands/init.ts`。
- Memory：`packages/krx/src/commands/memory/`、`packages/krx/src/lib/memory/`。
- 搜索：`packages/krx/src/commands/search/search.ts`、`packages/krx/src/lib/search/`。
- 路由：`packages/krx/src/commands/routing/route.ts`、`packages/krx/src/lib/documentation/`、`docs/manifest.yaml`。
- 健康检查：`packages/krx/src/commands/health/`、`packages/krx/src/lib/health/`。

## 验证入口

```bash
pnpm run test:harness
pnpm run check:docs
pnpm run preflight
```

端到端命令必须使用临时 `HARNESS_HOME`、`HARNESS_MEMORY_HOME` 和 `HARNESS_PERSONAL_HOME`，不要修改真实全局目录。
