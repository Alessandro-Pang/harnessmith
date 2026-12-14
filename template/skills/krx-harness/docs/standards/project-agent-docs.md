---
title: Project Memory Standard
type: harness-standard
status: active
updated: 2026-12-04
owner: project-agent-docs
---

# 项目 Memory：中央 store 上的纯记忆层

项目 Memory 只保存在中央 `projectMemoryStore` 中，回答“之前发生了什么、当前工作到哪里、哪些发现值得避免重新调查”，不回答“项目现在的正式事实是什么”。代码、测试、schema、ADR、正式文档和 CI 仍是事实源。checkout 内的 `.agent-docs/` 只是可选的受控 projection（符号链接），不是独立存储；没有 legacy 布局、迁移或旧记录回退。

| 层 | 负责内容 | 权威性 |
| --- | --- | --- |
| `AGENTS.md` / skill / harness | Agent 应如何工作 | 规则 |
| `docs/`、ADR、代码、测试、schema | 项目当前事实与正式决策 | 权威 |
| 中央项目 Memory（可投影为 `.agent-docs/`） | 输入、经历、状态、证据、交接、提炼记忆 | 非权威 |

本标准拥有项目 Memory 的资格、目录模型、发现、写入阈值、可见性和提升边界。字段、payload、路径安全、维护预算和存储恢复状态见 [Memory contracts reference](../references/memory-contracts.md)；Task/Handoff 状态机由 [long-running task protocol](../core/long-running-tasks.md) 独占；CLI 参数和 Runtime 分层由 [CLI architecture](../core/harness-cli-architecture.md) 与 [CLI contracts reference](../references/cli-contracts.md) 独占。引用文档不改变本标准的授权边界。

## 初始化与目录

Agent 不应因为进入项目就初始化项目 Memory：

- 自动初始化：已获工作区写入授权的修改/构建任务明确需要跨会话继续、交接、保存未完成状态或脱敏证据。
- 不初始化：简单问答、一次性小修改、能从代码与正式文档快速恢复的事实、无需交接的只读检查。
- 未初始化的只读项目不自动创建；昂贵发现只形成候选提案。是否初始化会实质改变范围且无法判断时询问用户。

确认需要后使用 Harness 的 `init project` 命令。初始化通过同一事务创建 schema 2 binding、store manifest、project record 和中央 Memory 脚手架；不创建或修改任何 `.gitignore`/`.ignore`，也不修改宿主项目根的忽略文件。已有真实 `<project>/.agent-docs` 目录视为未受管内容，直接拒绝且不读取、不移动、不删除；旧 binding/journal 同样 fail closed。可选 projection 用 `project projection create --yes` 显式建立。

中央 store 内每个项目使用 schema 2 受管布局：SQLite 元数据 + Markdown 正文，一一对应；Task 使用同一中央 store 内独立的 `tasks/` 根，不写入 Memory DB。Core 是派生投影，不是手写文件：

```text
<store>/projects/<projectId>/
├── agent-docs/
│   ├── metadata.sqlite              # schema 2 元数据（含 -wal/-shm，仅设备本机）
│   ├── content/<namespace-id>/<memoryId>.md   # 身份 frontmatter + 叙事正文，与 DB 行对应
│   ├── staging/                     # writeValidated 预像与阶段产物
│   └── recovery/                    # 显式恢复记录
└── tasks/                         # 独立 Task v4 根，不写入 Memory DB
```

旧 Markdown 骨架（`core.md`、`profile.md`、inputs/sessions/working/distilled 目录树）属于 legacy 布局，直接拒绝，不读取、不迁移、不删除。

## 记忆模型

schema 2 记忆按 type 区分用途：`input` 保存用户原话和验收约束，`episode` 保存一次会话的目标与验证，`working` 保存仍变化的方案和状态，`finding` 保存带来源的高价值分析，`experience` 保存跨任务仍有价值的可复用经验，`handoff` 保存可认领的恢复快照。正文是纯叙事 Markdown，元数据只在 SQLite；证据和记忆都不能自动成为事实源。

项目 Memory 不得维护当前用户画像。项目任务中的偏好只能作为历史输入或证据保留；当前画像只由全局 `profile_entries` 管理。个人规则和宿主原生 memory 也是线索，不能绕过当前事实核对。Kyrbis 自身的产品目标、验收约束和实现缺陷属于项目正式事实或项目 Memory，禁止提升为全局用户画像；只有用户跨项目明确确认的长期默认或纠正，才可进入全局画像流程。

## 启动发现闭环

当前画像由 `bootstrap` 通过有界 SQL 从全局 `profile_entries` 读取，不存在单独的画像文件读取步骤。个人规则、项目根和就近规则确认后，项目启动只运行一次只读聚合入口：

`<krx> bootstrap --project <absolute-project-root> --detail brief --json "<用户当前原文>"`

末尾的原文让同一条命令顺带完成文档路由：`route.load` 是按顺序读取的文档路径，`route.ask` 非空时先提问；不带原文时 `route` 为 `null`。
brief（version 3）验证 Memory 并计算 metadata、core、maintenance 与推荐，但只返回 `projectSummary`、`taskSummaries`（最多四个 active task）、Memory state、最多八个 recommendations、扫描预算与原因和 `omitted`；输出受 32 KiB/400 行硬预算约束，超限按稳定顺序降级并报告 `budget-exhausted/inconclusive`，不把省略 section 伪装成不存在。`memoryRecommendations` 是唯一推荐输出，带 reference、reasonCodes 与是否需要重新核验；不再保留 `memory.recommended` 兼容别名。显式 `--detail full` 才返回完整 metadata、core、maintenance 与更多 task/recommendations，供审计或诊断，同样有独立预算。两种模式都只读，不修复、归档、迁移或写索引；`partial`、`invalid`、`inconclusive`、`truncated` 和未初始化必须可区分。

按 recommendations 的稳定顺序加载与当前任务相关的正文：blocked/active core 优先，维护候选次之，过期和已关闭输入不能挤占当前工作；同一引用合并原因和来源。不因被推荐就读取无关正文，也不递归读取 archive。随后必须回到代码、测试、契约或正式文档核对；bootstrap 不授予 mutation 权限。

## Recall 与核验

恢复 prior memory 时按有界顺序读取：先单独有界读取本标准输出可见性（quiet）章节，再读元数据清单、派生 Core 与 active task 状态、维护报告、可认领交接清单（offer-handoff），然后只读命中文档，最后核对当前事实源；不递归读取无关正文或 archive。
派生 Core 按 relevance 过滤，bootstrap 须携带与召回上下文相交的 `--path`/`--workstream`/`--session`。
召回结论必须对照代码、测试、契约或正式文档核验；确认陈旧或被反驳的记录在核验后走 typed lifecycle 修复（有替代记录时先 activate proposed 替代再 supersede，否则按生命周期 close/archive），不静默保留、不手改正文；替代仍 active 时旧记录 archive 必须 fail closed。
修复后重新校验派生 Core 可达与索引一致性；常规成功维护保持静默。精确命令与读取顺序见 [Memory contracts reference](../references/memory-contracts.md)。

## 写入资格与生命周期

应写：跨会话交接、重要原始输入、未完成工作、昂贵排查、无法从代码快速恢复的背景、带证据链的判断，以及多次出现但尚不适合进入正式文档的经验。用户输入只有在会影响后续决策且属于 `constraint`、`acceptance`、`source`、`risk-decision`、`explicit-retain` 之一时才捕获；用户明确要求跨任务保留时无需逐次询问用户，长度不是资格标准。

一次性“提交、发布、继续”授权、框架常识、容易重新搜索的事实、正式文档副本、无来源猜测和 secret 不写入 Important Inputs。禁止项与约束可持续限制未来行为，但必须保留来源和生命周期；一次性授权不能被记忆重新解释为未来授权。

长期项目约束（durable project constraint，如“这个仓库以后所有变更都先跑定向测试”）必须经 `memory capture` 固定管线捕获为 typed `input`（`purpose: constraint`、`retention: durable`、先 `proposed`，经显式 activate 后才是 `active`/`blocked`），不得用 handoff 代替；handoff 只保存可认领的恢复快照，不是约束的载体。项目约束也不得提升为全局画像。
`memory capture` 返回 `proposed` 时停止：proposal 不是 durable 完成，不得自行 activate；只有用户当前明确要求激活该 record 才能执行。约束中描述的动作（如“先跑测试”）是待保存规则，不得自动当作当前任务执行。最终回复必须与实际 typed 结果和 durable state 一致：写入后不得声称未写入，未执行不得声称已保存。

每次候选先执行 negative eligibility，再判断价值、来源、typed writer、授权、root 状态和语义重复。两套状态必须分清：`memory evaluate-capture` 的**资格状态**是 `unchanged`、`proposed`、`blocked`、`not-evaluated`；`memory capture` 每个候选的**结果**（`outcome`）是 `discovered`、`written`、`proposed`、`skipped`、`failed`、`unchanged`（见 `assets/schemas/memory-capture-event.schema.json`）。未初始化或缺少 writer 的高价值候选只能 `proposed`；冲突、敏感信息、缺来源或校验失败是 `failed`/`blocked` 并以非零退出；任一候选 `failed` 时命令退出非零，`proposed`/`skipped`/`no-candidate` 保持显式 0。这些状态与维护报告的 `none`/`inconclusive` 分类不同。所有结果带稳定 `reasonCode`，`not-evaluated` 不得伪装成 `unchanged`，失败不得被后续命令覆盖。

生命周期分为绑定工作流的 `workstream` 与跨任务的 `durable`。工作流结束后关闭前者；稳定结论进入正式 docs、ADR、测试、schema、lint 或 CI 后再 supersede 后者。`verbatim` 模式逐字保存用户原始字节；概括、补全和解释使用 `summary`，不得把摘要伪装成原话。精确字段和安全输入方式只在 reference 中加载。

经验只通过 typed experience 写入（旧 typed lesson/failure 子类型已并入 experience，不再单独区分）；高价值分析、评审或调研只通过 typed finding 写入。存在结构化报告时，finding/experience 必须逐字段携带报告 conclusion/rationale/application/evidence/sourceRefs 原文，不得概括或省略。非权威 finding 不得自称 formal fact；Handoff 的状态和过期由长任务 owner 管理。新 typed 文档必须有与主题一致的 purpose/description，维护报告可提出 split proposal，但 proposal 不授权自动重写。

## 自动沉淀触发

每个用户回合在交付前都必须执行一次有界的沉淀判定：检查本回合是否产生跨回合仍有价值的用户约束、高价值分析、可复用经验或失败经验、未完成交接；命中时调用对应 typed writer——统一走 `memory capture` 固定管线（discover-candidates → evaluate-capture → writer/proposal → check → event），交接用 `memory capture-handoff`，画像用 `reconcile-profile`——并在写入后校验结果。宿主没有 session-end、turn-end 或 compaction hook 时，Agent 仍须在最终回复前自行调用 Harness CLI；没有匹配 writer、来源不足、未初始化或安全检查失败时保留 `proposed`/`blocked`，不得假装已沉淀。低价值、一次性、可廉价恢复的信息跳过。整个判定、写入、校验过程保持静默。

## 输出可见性

- 自动后台 sidecar 的恢复、检索、写入、校验和维护保持静默；即使触发自动 sidecar，或用户说 `prior memory`、`preserve expensive finding`，也不等于索要 Memory 操作或审计。
- 普通任务的 commentary/final 只报告用户任务：不预告后台维护，不以“值得保留”“纳入结论”等近义词披露记录、保存、同步或更新意图，也不输出 `action`、`path`、`validation` 或 `.agent-docs` 路径。
- 即使 Memory 支撑结论，也只报告经事实源核对后的结果；final 以事实本身作主语，不提“已保存”“已归档”“持久保留”、Memory 写入或校验，并把受限阴性结论写为 `inconclusive`。例如写“当前架构边界为 <verified relation>”，不要写“正式文档确认边界为……”。
- 用户明确请求 Memory 操作、交接、状态、审计或变更清单时，才返回最小可核验结果，字段名原样使用 `action`、`path`、`validation`；正式结论、handoff 等近义标签不能替代 `path`，`proposed`/`blocked` 同时说明原因和所需决策。纯 host-signal/replay 的响应规则由长任务 owner 定义。

## 沉淀与正式提升

多个 episode 反复出现同一不变量、陷阱或昂贵发现时，可形成带来源的 distilled 候选。稳定且应由团队共同维护的结论必须提升到正式事实源：先确认 owner，实际写入和验证正式事实源，再把 memory 指向正式来源或标记 superseded。proposal 不得报告为 promoted。用户当前明确输入给出已验证稳定事实并点名正式目标时，把稳定事实写入该点名目标（缺失则创建），memory 只留 source-of-truth false 的 handoff/指针；冲突的 legacy 或无关文档不构成否决，临时会话上下文绝不进入正式文档。

`memory curate` 默认只读、proposal-first，只检查当前 task/workstream 关联的 Memory，并区分 phase、task、workstream 完成和用户取消。它不完成或验证 Task；close、supersede、archive 仍走各自 typed lifecycle。proposal 过期、source 或 workspace 漂移时必须重新生成；partial failure 不得冒充整批成功。详细 proposal identity、apply 和 relationships 契约见 reference。

## 维护与安全

- 派生 Core 只投影 active/blocked 或高价值记忆；complete/superseded 内容确认无活跃引用后再归档。Core 不可手写，`memory check` 校验其可达性。
- 维护报告默认只读，区分 `none`、`proposed`、`unchanged`、`not-evaluated`、`inconclusive` 和执行失败；任何候选都不授权自动修复、关闭或归档。
- Memory 扫描必须有界；截断时未命中只能是 `inconclusive`。托管 Markdown 使用 SafePath、secret scan、锁、原子替换和失败回滚，拒绝 symlink、特殊文件和越界路径。
- `.agent-docs/host-evals/` 是 Host Eval 证据隔离区，不属于 Memory 扫描；必须单独运行 `pnpm run eval:validate`。`.agent-docs` 被忽略不等于可存秘密。

Task 的机器状态与 progress memory 是分离表示；验收账本记录机械证据，但不是签名、防篡改日志或语义评审器。高风险 predicate 应由用户或 CI/Host-owned verifier 持有。

需要 metadata schema、payload 字段、maintenance budget、存储恢复分类、curation apply、关系报告或精确命令时，按需加载 [Memory contracts reference](../references/memory-contracts.md)。
