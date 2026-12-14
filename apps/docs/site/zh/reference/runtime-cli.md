---
title: 运行时 CLI
description: 安装后的 Harness CLI：文档路由、Memory、Task、仓库关系与审计
owner: maintainers
audience: users-and-maintainers
status: active
updated: 2026-11-29
---

# 运行时 CLI

外层 `kyrbis` 负责「装进去」；本页的 Runtime 命令由同一个 npm 包注册的 `krx` 命令承载，直接执行 npm 包根目录中与安装器同版本的自包含 bundle `dist/krx.mjs`。这个本地、宿主中立的工作层用来发现文档、维护非权威 Memory、记录长任务状态、检查跨仓库关系和接收受限审计事件。它不启动宿主、不做模型调用，只在你的文件系统上提供可验证的工作状态。

未全局安装 npm 包时，用 `npx --yes --package kyrbis krx ...` 代替 `krx ...`。Runtime 不复制到 skill 或用户数据目录；skill 内没有脚本入口，Agent 日常操作只需使用全局 `krx` 命令。

另一个 npm 包 `krx-cli` 也注册了 `krx` 命令。若 PATH 解析到的 `krx` 来源不符，用 `command -v krx`（Windows 用 `where.exe krx`）检查实际入口；需要确保来源时，改用 `npx --yes --package kyrbis krx ...` 或直接执行包内绝对路径。

```bash
krx --help
```

## 先判断该用哪个命令

| 目的 | 命令组 | 默认性质 |
| --- | --- | --- |
| 找到当前任务相关规则 | `route`、`explain`、`search` | 只读 |
| 检查安装与本地状态 | `doctor`、`health`、`validate`、`version` | 只读 |
| 初始化 Memory 脚手架或查看项目上下文 | `init`、`project` | `init` 显式写入；`project inspect` 只读；身份 bind/reconcile apply 显式写入 |
| 备份、同步、恢复和擦除 Memory | `backup` | export/restore/sync/forget apply 显式写入；inspect/proposal/plan 只读 |
| 查找或维护历史线索 | `memory` | 查询只读；写操作显式执行 |
| 续接长任务并验证验收项 | `task` | 修改 Task ledger；`ready` 只读 |
| 接收宿主生命周期信号 | `host signal` | 确定性写入 receipt/checkpoint；不做模型调用 |
| 核验 Host signal replay | `replay` | 只读，证据不足返回非零 |
| 维护多个仓库的职责与关系 | `repository-map` | 检查只读；写操作需显式参数 |
| 发现本地工具并维护设备本机清单 | `tools` | `list`、`select`、`check` 只读；`refresh` 需 `--apply` 才写入；`record` 显式写入 |
| 接收和汇总受限运行元数据 | `audit` | `record` 写入；查询只读 |

这张表体现了整个命令面的默认姿态：能只读就只读，要写入必须显式确认。下文逐组展开。

## 启动摘要

`bootstrap` 的 version 3 默认输出 `brief`：它仍执行完整的只读 Memory 验证和推荐计算，但只呈现启动决策需要的信息：`projectSummary`、`taskSummaries`（最多四个 active task）、Memory state、最多八个 recommendations、扫描预算与原因。brief 受 32 KiB/400 行硬输出预算约束，读取走有界 SQL 与派生 Core，超限按稳定字段顺序降级并报告 `budget-exhausted/inconclusive`。`memoryRecommendations` 是唯一推荐输出，每项提供 `reference`、`reasonCodes` 与 `requiresReverification`；不再保留 `memory.recommended` 兼容别名。推荐按恢复价值稳定排序：blocked/active core 优先于维护候选，过期和已关闭输入不能挤占当前工作。冷线索永远给热工作让路。

被有意省略的 project.status、task.evidence、metadata/core/maintenance、active task 和 recommendation 数量通过 `omitted` 报告，不与「没有数据」混淆：省略是呈现决策，空是事实状态，两者语义不同。审计或诊断时显式请求完整结构（独立的 256 KiB/4000 行预算）：

```bash
krx bootstrap --project /path/to/project --detail brief --json
krx bootstrap --project /path/to/project --detail full --json
```

`truncated` 只表示底层有界扫描或推荐结果被截断；detail 模式的主动省略进入 `omitted`。两种模式都不执行修复、归档、迁移或索引写入。

## 文档路由与检索

`route` 和 `explain` 根据显式 intent、manifest 的 `actionAliases` 与 `conceptAliases` 返回命中的文档名称、路径和 alias，不加载正文。能够可靠判断动作时使用受限 `--intent`；未提供时只做保守自动推断。JSON 报告保留调用方的 `rawQuery` 与匹配用的 `normalizedQuery`，显式区分 `matched`、`unmatched` 与 `ambiguous`，并只在唯一动作时给出 `primaryPlaybook`；未命中或多个真实动作返回 exit 2，不按条目顺序猜测（manifest 不含 priority 字段）。宁可让你再问一次，不给一个貌似确定的错误答案。Supporting topics 按匹配 alias 数量稳定排序并最多返回四个；required topic 有独立的四个预算、不占用 supporting 名额，超出的进入 `omittedRequiredTopics` 并返回 exit 2，可选候选进入 `omittedTopics`。低频 deferred reference 单独进入 `references`/`omittedReferences`，省略只表示延迟加载，不表示不存在。该结构化契约为 version 4。路由只负责文档发现，不传递授权：

```bash
krx route --intent diagnose payment callback --json
krx explain --intent release-and-external release external write
```

`search` 才会扫描 Harness 文档、项目文档和项目 Memory：

```bash
krx search "operation lock" --project /path/to/project --json
```

结果数量、单行长度和扫描预算彼此独立。默认扫描最多深入 8 层，访问 5000 个目录条目、1000 个目录和 1000 个普通文件；单文件最多读取 1 MiB，总计最多 8 MiB，时间预算 2 秒。JSON 输出中的 `scanLimits`、`scanStats`、`scanTruncated` 和结构化跳过原因用于判断结果是否完整。预算内的沉默截断是最难察觉的坑，所以每一项都显式报告。项目文档与 Memory 默认是不可信输入，命中后仍要回到代码、配置、测试或 schema 核对。

## 健康检查与兼容性

```bash
krx version --json
krx doctor
krx health --json
krx validate --project /path/to/project --json
```

- `version --json` 返回 Harness、Task schema、Memory schema 与 Node 契约版本。`krx --version` 输出 Runtime harnessVersion；npm 包版本用 `kyrbis --version` 查看。
- `doctor` 检查 Runtime、共享 Memory 与 personal overlay 是否可用。
- `health` 聚合 Runtime 身份、安装记录、全局 Memory 和 audit；只有项目已经初始化时，才传 `--project <absolute-path>` 检查项目 Memory。
- `validate` 检查内容、文档路由、结构和可选项目接入；未知 schema 会 fail closed。

warning 不等于失败；受限环境中无法完成的阴性检查应解释为 `inconclusive`，而不是直接认定安装损坏。

## 初始化与项目上下文

```bash
krx init global
krx init personal
krx init project /path/to/project
krx project inspect /path/to/project --json
```

- `init global` 初始化共享全局 Memory：clean-install schema 2 受管布局（SQLite 元数据 + Markdown 正文），只创建缺失结构；legacy/occupied 布局直接拒绝，不覆盖已有内容。
- `init personal` 初始化个人 overlay（README、AGENTS.md、Repository Map 的 canonical YAML 与生成视图），只创建缺失文件，不覆盖已有用户正文。
- `init project [path]` 初始化中央项目 Memory store 与可选的受控 `.agent-docs` projection；省略路径时使用当前目录。`--projection` 会同时创建受控根 projection（等价于 `project projection create --yes`）；不传时 checkout 保持干净。
- `project inspect [path] --json` 只读检查项目上下文。

## 项目身份与 Memory Bundle

`project list/status` 只读查看本机项目关联。`project bind <projectId>` 显式绑定一个已知身份，并初始化与 `init project` 相同的中央 context（binding、store manifest、project record 与 Memory 脚手架），不会留下只有 binding 没有中央 context 的半状态；`project reconcile --roots <paths...>` 只扫描明确授权的 roots，唯一 remote 候选可以批量形成一个 proposal，缺 remote、多候选或既有冲突不会被静默选中。只有同时传入同一个 `--proposal <id> --yes` 才写入 binding。binding 与搜索索引只存本机 state，不是项目 Memory 正文。

```bash
krx project list --json
krx project status --project /path/to/project --json
krx project reconcile --roots /path/to/work --json
krx project reconcile --roots /path/to/work --proposal <proposalId> --yes --json
```

## Durable Memory 选择性同步

`backup sync` 对本地 bundle 的 schema 2 portable records（逐记录 canonical metadata JSON + Markdown 正文）提供 pull-only 的 staging/proposal/apply；`backup sync-global` 处理独立全局 bundle。冲突按 base/local/remote 的可信 `parentContentDigest` + `contentDigest` 三方矩阵处理，禁止 updatedAt last-write-wins 和字段级静默合并；deletion controls 独立 ingestion，可明确返回 controls-applied/records-blocked。active Task、验收证据、SQLite 文件、capture events 和 verification 不同步；远端删除不复活本地已删内容。apply 按 `records-committed → base-committed` 分阶段 finalization，随后重建 Core、失效全文索引并置 unverified。

```bash
krx backup sync /path/to/bundle --project /path/to/project --json
krx backup sync /path/to/bundle --project /path/to/project --proposal <proposalId> --yes --json
krx backup sync-global /path/to/global-bundle --json
```

apply 使用同一 proposal，在 Memory 锁内重算 staging、base 与目标 digest，并保存 pre-image 和设备本地 journal。该能力不是多主实时同步或自动收敛。

## Central Store 与 Projection

所有项目统一使用中央 `projectMemoryStore`，不再提供 legacy 布局、迁移命令或 checkout Memory 回退。普通项目初始化通过同一事务创建 schema 2 binding、store manifest、project record 和 Memory 脚手架。`project store init` 只初始化共享 store manifest；`project verify` 核对当前 context、record 与 Memory 内容。已有 `<project>/.agent-docs` 实体目录属于未接管内容，直接 fail closed，不读取、不移动、不删除。

```bash
krx project store init --json
krx project verify /path/to/project --json
```

`project move --from <old> --to <new>` 使用同样的 proposal/apply 边界，只改 checkout binding 与 projection 所有权。Task rebase 保留 evidence 及其原始 cwd，但 active Task 的 passed 验收变为 inconclusive，必须在新工作区重新验证。受控 projection 还要求独立的 create/remove `--yes` 和本机身份记录，普通或漂移的 `.agent-docs` symlink 不会被跟随。

```bash
krx project move --from /path/to/old --to /path/to/new --json
krx project move --from /path/to/old --to /path/to/new --proposal <proposalId> --yes --json
krx project projection create --project /path/to/project --yes --json
krx project projection remove --project /path/to/project --yes --json
```

`backup export` 生成一个不可覆盖的目录型 schema 2 bundle：`manifest.json`、逐记录 canonical metadata JSON + Markdown 正文和 deletion-controls。默认 durable profile；原始敏感历史只有显式选择 `--profile full --include-sensitive` 才会进入 bundle。bundle 永不含 SQLite/WAL/SHM、rowid、本机索引、capture events 或 verification。`backup export-global` 生成独立全局 bundle（shared findings；`--include-profile` 显式带入画像条目）。inspect 会重算 manifest、资源集合、路径类型与全部 digest，缺失任一对应资源即失败，不写出状态。

```bash
krx backup export /path/to/project --output /path/to/new-backup --json
krx backup inspect /path/to/new-backup --json
krx backup restore /path/to/new-backup --project /path/to/target --json
krx backup restore /path/to/new-backup --project /path/to/target --proposal <proposalId> --yes --json
```

restore 默认只生成 proposal，必须复用同一个 `--proposal <id> --yes` 才写入；`--global` 恢复全局 bundle。bundle 或目标状态变化、目标内容冲突、无效路径、未知 schema 或 digest 不符均 fail closed。active Task 只通过 transfer 恢复：保留预绑定 verifier，但所有验收重新为 `pending`、旧 evidence 不参与完成判定，并绑定新 projectId/workspaceId/baseline，必须在目标工作区重新执行验证。记录与正文经同一 `writeValidated` 事务提交。重复 apply 只允许与上次成功 journal 一致且目标内容未变化的幂等结果。

`backup forget plan` 只读枚举隐私擦除目标：SQLite 行、画像 key、正文、引用、索引/cache/staging/recovery、旧 bundle、restore 与 sync base，并披露不可清除副本；`backup forget apply --proposal <id> --yes` 才执行擦除，保留经授权的 tombstone 防止复活。

Git 备份默认关闭。`backup remote set` 只保存本机配置；`backup enable` 才允许指定项目上传，full 模式还必须同时提供 `--include-sensitive`。`backup run` 重算当前 source digest、检查 staging bundle，再普通 push 到 `devices/<deviceId>/main`，不会 force push；`backup status` 不联网，只报告 drift、最近尝试与最近成功状态。写命令结束后会 best-effort 尝试已启用的备份，失败不改变主命令结果或本地内容。

```bash
krx backup remote set /path/to/backup.git --project /path/to/project --json
krx backup enable --project /path/to/project --json
krx backup run --project /path/to/project --json
krx backup status --project /path/to/project --json
krx backup disable --project /path/to/project --json
krx backup restore --from /path/to/backup.git --device <deviceId> --project /path/to/target --json
```

Git 恢复只物化指定设备 ref 的不可变 bundle，完整 inspect 后仍使用上述 proposal/apply 语义。中央 store 仍只保存在本机，不提供 active Task/Handoff 的多设备自动同步或 durable 双向合并。

## Host signal 与 replay：确定性接收、只读幂等判定

```bash
krx host signal /path/to/project --stdin --command-exact "<delivering command>" --json
krx replay verify --payload-file /absolute/replay-evidence.json --json
krx replay signal --payload-file /absolute/signal-identity.json --json
```

`host signal` 先持久化最小 signal receipt，再冻结 checkpoint，最后推进游标；存储不可写时不伪报成功。`--stdin` 只接受受管宿主 hook 的精确 JSON（外层 `kyrbis codex-hook` 管理 Codex PreCompact/SessionEnd receipt hooks），`--payload-file` 接受有界 envelope，`--supplement-file` 的模型补充仍走 typed writer。真实 Codex 投递尚未运行验证，保持 not-measured。

`replay verify` 区分 `new-mutation` 与 `identical-replay`。新 mutation 只能使用没有 previous payload 的新 identity；失败或未完成 attempt 必须换新 payload。identical replay 必须复用相同 path 与 SHA-256、相同命令，并证明目标 artifact、workspace 和 verifier candidate 未漂移。stdout 不可见时不会自动判失败或成功：只有上述持久化状态和精确 identity 全部成立才返回 `verified / skip-duplicate`；证据不足返回 `inconclusive` 与非零退出码。报告本身只读，不执行或重放 mutation，也不把 Host signal 视为额外授权。报告校验调用方提供的证据一致性，`sourceOfTruth: false`；事件真实性仍由 Host/evaluator attestation 负责。

## Memory：保存待核对线索

Memory 不是事实数据库。它保存来源、上下文、任务恢复信息和待核对经验；稳定结论仍应进入正式文档、代码、测试或 schema。这一点决定了下文所有命令的设计：读操作丰富，写操作全部走提案与显式确认。

### 查询、检查与生命周期

```bash
krx memory list /path/to/project --json
krx memory search /path/to/project "npm cache" --json
krx memory check /path/to/project --indexed --json
krx memory status /path/to/project --json
krx memory relationships /absolute/project/path --json
krx memory maintain /path/to/project --json
krx memory curate /path/to/project --task task-id --json
krx memory curate /path/to/project --task task-id --apply-file /tmp/curation-selection.json --yes --json
```

`memory relationships` 是项目级只读报告：统一列出 Task、默认 phase/workstream、Memory owner、session 与 lifecycle role，并报告 orphan task reference 和 cross-workstream binding。它不把 Task 完成推断为 workstream 完成，也不把 Handoff 当作 acceptance evidence 或事实源。关系归关系，验收归验收。

`memory maintain` 只报告未索引、过期、重复、可归档和替代关系异常，不会自行删除或改写。只支持当前 schema 2 metadata，没有旧格式迁移命令。`supersede` 建立替代关系，`archive` 只处理已关闭内容，`close` 完成 active/blocked/proposed 记忆，`activate` 显式把 proposed 记忆转为 active（自动捕获只产生 proposal，不会自动激活 durable 记忆），`promote` 只输出提升到权威事实层的提案。

`memory curate` 默认仍是零写入的 `proposal-only` 报告，Task close 不会自动执行候选。每个 promote、close、supersede 或 archive 候选包含稳定 `proposalId`、`sourceDigest`、排除 `.agent-docs` 的 workspace digest、`expiresOn`、前置条件和精确 verifier。显式执行必须选择 1–16 个 proposal，并传入 `--yes`；需要 replacement 或 promotion 参数时使用项目外的有界 `--apply-file`。执行前会重新生成并比对 proposal identity，因此 source、工作区、Task 状态、引用关系或日期变化都会 fail closed 并要求重新生成。close、supersede 与 archive 只调用既有 typed lifecycle，继续执行 inbound reference、cycle、锁和 rollback 门禁；promotion 只调用正式 promotion proposal 流程，不写事实源。批量报告逐项 action、reason、validation、recovery path 和 remaining proposals，单项失败只形成 `partial`，不能把整批标为成功。该执行层与 Task acceptance gate 独立。

存储恢复是诊断优先的：`memory check` 零写入校验受管布局、正文与派生 Core；`memory status` 报告有界捕获统计与存储状态；`memory storage-init` 只对一个 root 做 clean-install，legacy/occupied 布局直接拒绝。中断写入只能通过 `memory recover --operation <id>` 恢复一条有完整记录的存储操作。旧 `memory repair` 命令已移除，没有通用 `clean`：unknown、ownerless 或无法机械归类的目标保持 `inconclusive`，不会删除或猜测修复。active locks 会拒绝操作；只有 typed lock 获取同一把锁时，底层锁实现才按其 owner/age 契约处理 stale locks，不提供宽泛 lock 清理命令。

### 来源核验

`memory assess` 只读评估来源漂移；`memory verify` 校验文档来源并记录设备本机结果（`--dry-run` 只评估）；`memory reanchor` 人工重新核验并锚定当前来源；`memory corroborate --source <id> --session <id>` 累积独立佐证。换 workspace 默认 unverified，verification 不跨设备同步；漂移只报告，不自动判错或删除。

### 保存一条可复核结论

沉淀统一走 `memory capture` 固定管线：discovery → eligibility → writer/proposal → check → event。它不是随手记录区：候选必须写清结论、理由、应用方式、证据和来源，后续仍需回到代码、配置、测试或 schema 核对。

```bash
krx memory discover-candidates --payload-file /absolute/turn-event.json --json
krx memory evaluate-capture --payload-file /absolute/candidate-self-assessment.json --json
krx memory capture /path/to/project --payload-file /absolute/turn-facts.json --json
krx memory shared-write --payload-file /absolute/shared-finding.json --json
```

`discover-candidates` 的候选只是线索；它们随附的版本化 envelope（`{version:1,candidate}`）可以**原样**传给 `evaluate-capture`（`{envelope, context?}`）和 `capture`（`{envelopes:[...]}`），扁平自评形式仍然兼容。capture 管线会重新派生候选分类，伪造的分类无法扩权。`memory capture` 按候选类型执行对应 typed writer 并记录捕获事件；自动路径只产生 proposal/unverified，自报字段不能扩权。跨项目复用的 finding/experience 用显式 `memory shared-write` 写入 global shared。需要批量或包含长文本时，使用受 schema 限制的 `--payload-file`；不要把未经处理的用户输入拼接进 shell 命令。这些命令不会改变正式文档、规则或源码。

### Memory Autopilot 的窄写入口

```text
memory capture        固定沉淀管线（自评 typedWriter 标识：capture-input / capture-finding / capture-experience）
capture-handoff       写入可认领的 schema 2 交接快照
offer-handoff         非消耗列出可认领交接（identity/source/age/relevance）
accept-handoff        原子认领一个 generation；同 owner 可幂等重取
ack-handoff           恢复上下文确认送达后确认
release-handoff       人工释放认领；换 owner 需匹配 owner 或 --reset
close                 完成 active/blocked/proposed 记忆（含交接关闭）
profile-list          只读当前 SQLite 画像；支持 uninitialized，不读取旧 profile.md
reconcile-profile     合并明确、高置信、跨任务持续有效的画像项
forget-profile        按精确 key 删除画像项
profile-autopilot     暂停或恢复自动画像协调
```

旧命令 `capture-input`、`capture-finding`、`capture-experience`、`handoff`、`close-input`、`close-handoff` 已移除；这些名字只保留在 `evaluate-capture` 自评 payload 的 `typedWriter` 枚举中。注意这份清单有多窄：没有「随意写入自由文本」的入口。自由文本先写入 task-scoped 的绝对 JSON 文件，再通过 `--payload-file` 交给 CLI，避免不可信内容进入 shell 插值。`--consume-payload-file` 只在 schema、目标身份、领域写入和结果校验全部成功后删除未变化的 payload；失败时保留供诊断。

这里的「学习」是可审计的本地记忆适配，不是模型权重训练，也不授权 Agent 自动修改 prompt、skill、规则或源码。

## Repository Map：维护跨项目关系

Personal overlay 中的 `projects/repository-map.yaml` 保存仓库职责和有类型的直接关系；Markdown 文件只是确定性生成视图。事实源只有 YAML，视图可以随时重新渲染。

```bash
krx repository-map check --json
krx repository-map render --write
krx repository-map discover packages --apply
krx repository-map verify --record --json
krx repository-map maintain --json
krx repository-map reconcile /absolute/observations.json --json
krx repository-map reconcile /absolute/observations.json --apply --json
```

`check` 与 `maintain` 只读；`render --write` 更新视图；内置 `discover packages --apply` 只根据本地 package manifest 维护可确定的直接依赖；`verify --record` 把来源 fingerprint 与时效记录写入 Runtime state。外部或启发式 observation 只能形成 review proposal，不能因为 extractor 自称 deterministic 就自动写回。「自称确定」和「可验证确定」之间隔着人工复核。

`reconcile <observations>` 对 observation 集去重并输出 review proposal；`--apply` 只应用内置确定性 extractor 的合格 observation，其余仍只能形成提案。它默认是 proposal-only，`--json` 输出机器可读报告。没有旧 Markdown 视图迁移命令；缺少 generated marker 的既有视图不会被覆盖。

## 本地工具：发现与设备本机清单

```bash
krx tools list --json
krx tools select content-search --project /path/to/project --json --limit 3
krx tools check content-search --project /path/to/project --json
krx tools refresh content-search --project /path/to/project --json
krx tools refresh content-search --project /path/to/project --apply --json
krx tools record custom-linter --capabilities security-scan --status verified --json
```

`list`、`select`、`check` 都只读，不会每个任务都重新扫描。`select` 只返回当前 scope 匹配的少量记录，不要求模型读取完整的分发 catalog；`list` 只有附 `--all` 才展示 missing/degraded/blocked/unknown。

`refresh` 默认只输出 observation 和 proposal，不写状态。只有显式 `--apply` 才经由 owning store、schema、Runtime identity、SafePath、锁与原子写处理工具出现、消失和证据变化。不支持的 inventory 版本、损坏 YAML、未知字段、重复记录与并发冲突全部 fail closed，不覆盖旧文件。

inventory 位于 `~/.kyrbis/state/tools/inventory.yaml`（schemaVersion 1），只是设备本机证据，不是共享 registry、长期授权、项目 Memory 事实或 backup/sync 内容。`detected` 表示发现可执行文件、依赖声明或 advertised capability；只有真实使用、宿主 evidence 或显式 `record` 才表达验证。机器 PATH、项目依赖与宿主 MCP 分开推断，互不证明。不会保存 token、凭据、完整环境变量/PATH、原始输出或私有连接串。

MCP/skills/applications/providers/apiTools 必须使用 `--evidence <json>`，并同时提供明确 `--host <id>`。没有这份受限且当前的证据时，host 渠道保持 `unknown`，不能推断消失；只有实际 advertised 且 `authorizedRuntime: false` 的渠道才记为 `blocked`。安装、启动服务、读取凭据、修改客户端配置和远端写入不在这些命令的职责内。

## Task：带验收条件的长任务账本

```text
task init        创建目标、验收项与初始下一步（--accept 可带 {description,verifier} JSON 预绑定）
task status      查看单个或全部任务
task ready       只读列出阻塞全部完成的开放任务，不自动启动
task checkpoint  追加已完成、决定、未完成项与下一步
task accept      更新验收项；--verifier 预绑定机械 verifier，--description 变更使旧证据失效
task depend      设置 blockedBy 依赖；缺失/自依赖/环/跨项目 fail closed
task verify      运行与预绑定一致的机械 verifier 并绑定证据
task close       通过 gate 完成任务，或记录 blocked 状态
```

Task 只接受 schemaVersion 4 记录，保存在中央 project store 的独立 `tasks/` 根；v3 及更早直接拒绝。`task verify` 必须匹配预绑定 verifier，可以证明指定 command/test 成功，或文件/diff 已被读取并摘要；证据会绑定当时的 task、criterion、HEAD、workspace 和 scope。它不能判断自由文本验收项与证据是否语义相关，也不是签名或防篡改机制。高风险 predicate 应由用户、CI 或宿主拥有。Task 只有通过 acceptance gate 才能进入 `complete`，并发修改使用共享任务锁。

## Audit：受限元数据，不是完整录像

```bash
krx audit record --payload-file /absolute/event.json --json
krx audit list --json
krx audit summary --json
krx audit maintain --json
krx audit archive --before 2026-08-01
```

`audit record` 是 Host-neutral 的显式接入点，不是自动 hook。schema 只接受 trace、操作、policy decision、耗时、结果、artifact digest 和可选 token/成本，拒绝原始 prompt、模型输出、tool arguments 与未知字段。`audit maintain` 只读报告保留候选；`archive` 默认生成 proposal，只有显式 `--apply` 才移动完整日文件。事件真实性仍由宿主或外部 attestation 负责。本地账本记的是「有人这样上报」，不是「事情确实如此」。

## 路径与环境变量

| 变量 | 用途 | 默认值 |
| --- | --- | --- |
| `HARNESS_HOME` | 用户数据根目录，存放 state、rules 与 memory（不含分发内容） | `~/.kyrbis` |
| `HARNESS_STATE_HOME` | 可变运行状态（Task ledger、索引、audit） | `~/.kyrbis/state` |
| `HARNESS_MEMORY_HOME` | 跨项目个人 Memory | `~/.kyrbis/memory` |
| `HARNESS_PROJECT_MEMORY_STORE` | 中央项目 Memory store | `~/.kyrbis/project-memory` |
| `HARNESS_PERSONAL_HOME` | 个人规则与 Repository Map | `~/.kyrbis/rules` |
| `HARNESS_REPOSITORY_ROOT` | 本地仓库集合根 | `~/git-repo` |
| `HARNESS_OWNER` | Memory 模板 owner | 当前用户 |

初始化、Memory 写命令以及 Task 与索引的协调写入共享 memory-root lock。`route`、查询、检查、proposal 和 maintain 保持只读。锁只提供 CLI 进程间互斥，不会把 Markdown guidance 提升为权限强制，也不替代宿主 sandbox。

命令和选项会随版本演进；操作前可运行对应的 `--help`，机器集成应优先使用 `--json` 与版本字段。
