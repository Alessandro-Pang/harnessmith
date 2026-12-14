---
title: Project Memory Contracts
type: harness-reference
status: active
updated: 2026-12-04
owner: project-agent-docs
---

# Project Memory Contracts

这是 `project-agent-docs` 的低频机械参考。只有实现、诊断、审计或明确需要精确字段时才加载；普通任务先遵循
[Project Memory Standard](../standards/project-agent-docs.md) 的资格、授权和可见性规则。这里的 schema、预算和命令
仍以当前 CLI、测试和 schema 为事实源，文档示例不能替代验证。

## Schema 2 Metadata

每个 Memory root 是一份受管布局：`metadata.sqlite`（含 -wal/-shm，仅设备本机）+ `content/<namespace-id>/<memoryId>.md`
身份 frontmatter + 叙事正文 + `staging/` + `recovery/`。结构化元数据只存 SQLite；旧元数据 frontmatter 已移除，但每份正文仍必须包含唯一且合法的 `schemaVersion: 2` 与 `memoryId` 身份 frontmatter，并与 DB 行匹配。canonical record 契约由
`assets/schemas/memory-record.schema.json` 拥有，关键字段：

- `schemaVersion: 2`、`memoryId`（`mem_` + 32 位 hex）、`type: input|finding|experience|handoff|working|episode`、
  `kind: input|episode|working|distilled`、`status: active|blocked|proposed|complete|superseded|archived`。
- `namespace`（`global`、`global:shared` 或 `project:<projectId>`）、`disclosure: project|shared|deny`、
  `relevance`（paths/workstreams/sessions）、`sourceRefs`、可选 `sourceProject`、`factClass`、
  `retention: workstream|durable`、`expiresAt`。
- `bodyPath` 与 DB 行一一对应；`contentDigest` 绑定 canonical metadata + 正文，`semanticDigest` 只用于查重，
  `parentContentDigest` 是同步三方比较的可信 base。设备本地 revision、capture events 与 verification 不进入 portable record。

写入统一走 `writeValidated`：staging/pre-image → prepared → body-replaced → metadata-committed → committed，
提交前故障回滚、提交后故障 roll-forward；中断操作只通过 `memory recover --operation <id>` 显式恢复。
写入后校验目标、正文 digest 和全根 schema；任何后续成功命令都不能覆盖前一条执行失败。

## 已移除的旧格式（只拒绝，不迁移）

以下旧契约不再是当前事实源，遇到时 fail closed，不读取、不转换、不删除：

- frontmatter 元数据（`schema-version: 1`）与旧 typed 版本字段 `input-schema-version: 2`、
  `document-purpose-schema-version: 1`、`finding-schema-version: 2`、`experience-schema-version: 2`。
- 旧 type 名 `analytical-finding`、`operational-experience`、`user-profile` 等；当前 type 枚举见上。
- 旧命令 `capture-input`、`capture-finding`、`capture-experience`、`handoff`、`close-input`、`close-handoff`、
  `memory repair`；统一由 `memory capture`、`memory capture-handoff`、`memory close` 与存储恢复替代。
  这些名字仅保留在 `evaluate-capture` 自评 payload 的 `typedWriter` 枚举中，不是可执行命令。
- 手写 `core.md` 入口与 `profile.md` 画像文件；Core 是派生投影，画像在 `profile_entries`。
  旧 `close-input` 对 `core.md` 可达引用的手工维护随之移除，input 关闭走 `memory close`。

## Input payload

输入模式必须显式选择（`mode: verbatim|summary`）：`verbatim` 只允许用户原始字节，`summary` 才能包含 Agent 的概括、补全或上下文拼接。
标题可以概括，但不能用标题或摘要伪造用户原话。**存储记录**的 input 契约字段是 `title`、`content`、`source`、`mode`、
`purpose`、`retention`，以及可选 `workstream`、`scope`、`sourceRefs`；`purpose` 只接受
`constraint|acceptance|source|risk-decision|explicit-retain`，`retention: workstream` 必须绑定稳定 workstream。
这些是落盘记录的字段，不是 `memory capture` 的 CLI payload：capture 的 payload 只接受 `events`/`envelopes` 与
`taskReadOnly`/`origin`/`authorized`/`source`/`highValue`（见 `memory capture --help`），事件 `source` 只接受
`chat|tool`。字段命名、文件消费和重试方式由 [CLI contracts](cli-contracts.md) 约束。

`memory capture` 的 discovery 把项目范围内的长期约束（`project-long-term-constraint`）固定映射为 typed `input`
（`purpose: constraint`、`retention: durable`），writer 先落为 `proposed`，只有显式 activate 才转为 `active`（或 `blocked`）；
proposal 不能冒充 durable 完成。handoff 由独立的 `memory capture-handoff` 承载恢复快照，不能替代约束 input 或全局画像。

自动产生的自由文本必须由非 shell 文件能力写入 task-scoped 绝对 JSON，再通过 `--payload-file` 传递；禁止 shell
插值、重定向或命令替换。不确定的文本、secret、Token、Cookie、验证码、私钥和未脱敏生产数据拒绝写入。

## Typed experience 与 finding

经验与高价值分析经 `memory capture` 管线或显式 `memory shared-write`（global shared）写入。新记录必须有非空
结论、理由、应用、证据和来源引用；证据与来源必须是有界单行，不能把完整日志或源码复制进正文。

存在结构化报告（评审、调研、排障或验证输出）时，capture payload 必须逐字段携带报告的 conclusion、rationale、
application、evidence、sourceRefs 原文（verbatim field carry-over）：结论/理由/应用按报告原文承载，
evidence/sourceRefs 逐项保留有界单行；不得概括、改写、合并或省略字段。内容绑定按报告原文核验，
空壳或摘要化记录不满足内容绑定，视为未完成写入。

来源引用必须保持可追溯边界：项目文件使用相对路径，跨对象来源使用带非空载荷的 typed pointer（例如
`task:<id>`、`memory:<memoryId>`、`verifier:<command>`）。绝对路径、主机路径遍历和空指针会被 writer 拒绝；
引用本身不等于事实证明，仍需由对应 verifier 或事实源重新核验。

finding 只接受 `analysis`、`review`、`research`，并显式标注 `fact-class: settled-fact|current-state|verification-pointer|recovery-state|formal-fact`。
非权威 finding 不得标为 `formal-fact`；易漂移的 current/recovery state 只能保存重取状态的 verifier pointer，
durable finding 不能保存 `current-state` 或 `recovery-state`。`durable` finding 进入 `distilled` kind，
`workstream` finding 进入 `working` 并绑定 expiry。

新 typed 文档必须声明与 title 对齐的 purpose，description 必须包含同一主题。lesson/finding 以 semanticDigest 去重，
合并来源和证据，不追加重复流水。

## Eligibility 与结果

`memory evaluate-capture --payload-file <path> --json` 是只读统一资格入口。它先检查 negative eligibility，
再检查价值、来源、typed writer、授权、root 状态和语义重复；不会初始化 Memory，也不代替具体写命令。

三条命令共享同一个版本化 CaptureEnvelope（`{ version: 1, candidate }`）：`discover-candidates` 输出
`{ version: 1, candidates, envelopes }`，envelope 携带连续的 `sourceDigest`（即 candidateDigest）；
`evaluate-capture` 接受 `{ envelope, context? }`，从候选机械派生扁平资格自评，context 只是 advisory 提示
（`taskReadOnly`/`authorized`/`rootInitialized`/`existingMatch`），结果附带 `candidateDigest`；`capture` 接受
`{ envelopes: [...] }`，让同一身份从发现贯穿到写入。envelope 是传输契约，不是授权来源：授权、root 状态、
secret 与重复仍由 capture 管线机械重算，自报 context 不能扩权。

旧扁平形式保持兼容：`evaluate-capture` 的扁平自评全部 key 必填，缺一或多一都拒绝；`capture` 的
`{ events: [...] }` 仍走 discovery。自评语义覆盖：资格判断是否真实执行、候选类型与生命周期、对应 typed writer、
任务只读性、价值、来源可核验性、授权、root 初始化状态，以及 secret、敏感数据脱敏、一次性授权、可廉价恢复、
权威事实重复等负面事实与语义重复匹配。精确 key 名、枚举值和完整示例由 `memory evaluate-capture --help`、
`memory capture --help` 与源码
`packages/krx/src/lib/memory/input/memory-capture-eligibility.ts`（判定语义）、
`packages/krx/src/lib/memory/input/memory-capture-envelope.ts`（envelope 派生）、
`packages/krx/src/program/memory/memory-capture-eligibility.ts`（payload schema）拥有，本文件不穷举。

`discover-candidates` 的候选只给出 `kind`、`retention`、`purpose` 等线索；Agent 需把 `kind` 映射为 `candidateKind`、
选定 `typedWriter`，并自行补齐来源、价值、授权与 root 状态。`memory capture` 把 discovery → eligibility →
writer/proposal → check → event 固定为一条管线；自动路径只产生 proposal/unverified，自报 origin/authorized/source
不能扩权。任一候选 failed（secret/storage/authorization 等）时命令以非零退出；proposed/skipped/no-candidate 保持
显式 0。durable proposal 只有经显式 `memory activate <scope> <memoryId>` 才转为 active；自动路径不自行激活。

两套状态必须分清，不能互相冒充：

- `memory evaluate-capture` 的**资格状态**是 `unchanged`、`proposed`、`blocked`、`not-evaluated`；没有运行资格判断
  必须是 `not-evaluated`，缺少 writer 或未初始化的高价值候选是 `proposed`，冲突、敏感信息、来源缺失或校验失败
  是 `blocked`。
- `memory capture` 每个候选的**结果**（`outcome`，见 `assets/schemas/memory-capture-event.schema.json`）是
  `discovered`、`written`、`proposed`、`skipped`、`failed`、`unchanged`；`created`/`updated` 只是底层
  `StorageWriteOutcome.action`，不会出现在 capture 输出里。

每个结果带稳定 `reasonCode`；完全重复才可 `unchanged`，新来源交给原 typed writer 合并。

## Source verification

`memory assess` 只读评估来源漂移；`memory verify` 校验文档来源并记录设备本机结果（`--dry-run` 只评估）；
`memory reanchor` 人工重新核验并锚定当前来源；`memory corroborate` 在既有记录上累积独立佐证来源。
正文、canonical metadata、source-refs、外部来源 digest 或 workspaceId 漂移都会使 verification 失效；
换 workspace 默认 unverified，verification 不跨设备同步，人工纠正在索引重建后保留。漂移只报告，不自动判错或删除。

## Promotion、curation 与 relationships

`memory promote` 只生成 typed proposal，不写 ADR、docs、tests、schema、lint 或 CI。proposal 必须声明目标
类型、owner、理由、原始证据、精确 verifier、source freshness、目标 dirty state、授权状态和未满足条件；
目标已承接结论时也只能形成带 adoption evidence 的 supersede candidate。

用户当前明确输入给出已验证稳定事实并点名正式目标路径时，这是对该写入的当前授权：把稳定事实写入点名目标
（缺失则创建），memory 只保留 source-of-truth false 的 handoff/指针并引用该目标。冲突的 legacy 或无关文档
不构成否决，也不是提升目标；临时会话上下文绝不进入正式文档。`memory promote` 仍是 proposal-only，不替代用户明确指示的正式写入。

`memory curate <project> --task <id> --json` 默认只读，按当前 task/workstream 生成 promote、close、supersede、
archive、skipped 或 `result: none` 候选，并区分 phase/task/workstream 完成与 user-cancel。候选必须有稳定
`proposalId`、source digest、workspace digest、`expiresOn`、前置条件和 verifier。显式 apply 只接受有界 proposal
集并带 `--yes`；执行前重新核验 source、Task、引用、cycle、权限和 dirty drift，stale/changed/expired 必须重新生成。
promotion 仍只生成正式 proposal，close/supersede/archive 走各自 typed lifecycle；partial failure 逐项报告，不能
冒充整批成功，curation apply 与 acceptance gate 相互独立。

多个 `task:` source ref 表示共享 owner；只结束一个 task/workstream 时不得关闭或归档共享文档。`memory relationships
<project> --json` 只读汇总 Task、phase/workstream、Memory、session 与 owner，报告 orphan task reference 和
cross-workstream binding，不创建新的权威状态层。

## Recall 读取顺序与修复

恢复 prior memory 的有界读取顺序：单独有界读取 project-agent-docs 标准输出可见性章节（quiet）→ `memory list <scope> --json` 元数据 →
`bootstrap --project <path> --detail full --json` 派生 Core 与推荐 → `task status --project <path>` active task 状态 →
`memory maintain <scope> --json` 维护报告 → `memory offer-handoff <scope> --json` 可认领交接清单 → 只读命中文档正文 → 当前事实源。
quiet 读取先于首条 agent 消息；不递归读取无关正文。
bootstrap 的派生 Core 按 relevance 过滤：必须携带与当前召回上下文相交的 `--path <path>` / `--workstream <id>` / `--session <id>`，
受限记录才会进入 Core references；观察或恢复指定 session 的交接时传入该 session base。offer 只列 identity/source/age/relevance，
不消费正文，认领仍走 accept/ack/release。
召回结论核验后，陈旧/被反驳记录走 typed lifecycle：有替代记录时先确认替代已 active（proposed 替代必须先显式
`memory activate <scope> <newId>`），再 `memory supersede <scope> <oldId> --by <newId>`；否则按生命周期 `memory close`/`memory archive`。
archive 只转移 closed 且无活跃引用的记录：替代仍 active/blocked 时旧记录持有入站 `supersedes` 引用，archive 必须 fail closed，不得用 --force 绕过。
唯一例外是 typed curation apply：`memory curate --apply` 会为**已过期**的 `working` 记录生成 archive 提案，并对 active/blocked 源记录使用内部 force；
该 force 只绕过状态门，入站引用门仍然 fail closed。手工 `memory archive` 不得用 `--force` 绕过引用门。
修复后运行 `memory check <scope> --indexed --json` 验证索引一致与派生 Core 可达。常规成功维护保持静默，不在 commentary/final 披露。

## Maintenance 与存储恢复

Core 是只读派生投影，从不写盘；`memory check` 校验 SQLite integrity/foreign key、DB 行与正文 memoryId/contentDigest
对应、missing/orphan content、非法链接、Core 可达与 recovery-required。`working` 必须有 expiry；维护报告只读，
不自动删除、关闭或归档。

维护 candidate 必须带 category、outcome、reason code、证据、suggested action、风险和 eligibility 状态；
`none`、`proposed`、`unchanged`、`not-evaluated`、`inconclusive` 与 execution failure 分开表示。扫描必须声明
条目、单文件、总字节和时间预算；截断时未命中只能是 `inconclusive`。

`memory storage-init` 只对一个 root 做干净安装；legacy/occupied 布局直接拒绝。`memory recover --operation <id>`
只恢复一条有完整记录的存储操作，复用 identity、SafePath、lock、atomic write 和 rollback。`memory status`、
`storage-init`、`recover`、`capture` 都接受统一 `--global` / `--project <path>`（与位置 scope 互斥；省略位置
参数不等于显式 `.`，只有省略形态可与 flag 组合，字面 `project` 不是可用 scope）；`shared-write` 只写 global
shared 命名空间，只接受 `--global`。scope 语法由
[CLI contracts](cli-contracts.md) 拥有。没有通用 repair/clean
命令：unknown、ownerless、身份不完整或无法机械归类的目标保持 `inconclusive`。active lock 直接拒绝，stale
lock 只能由同一 typed lock acquisition 回收。

`memory status` 与 bootstrap 的 managed 状态不代表健康：DB↔正文一致性检查按 memory_id keyset 分页覆盖全量
文档（总预算 10000 行，单页 256），报告 `examined/total/complete`。任何 missing body 或 identity/digest drift
都 `valid:false`（bootstrap `invalid`）且漂移文档不再被推荐；预算耗尽时 status 以
`body-consistency-incomplete` diagnostic 保持 `valid:false`，bootstrap 保持 `inconclusive` 且不推荐任何未检验
文档，不得把未覆盖解释为健康。

托管布局拒绝 symlink、特殊文件、路径碰撞和越界路径；目录 0700、文件 0600（可表达 POSIX mode 的平台）。
`.agent-docs/host-evals/` 不参加 Memory 扫描，需单独运行 `pnpm run eval:validate`。

维护、替代和归档命令都必须保留失败路径。详细 Task/Handoff 证据与 replay 由
[task and replay contracts](task-and-replay-contracts.md) 拥有，CLI 字段由 [CLI contracts](cli-contracts.md) 拥有。
