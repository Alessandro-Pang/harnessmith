---
title: Kyrbis 当前版本最终优化方案
description: 以破坏性更新完成 Guidance、SQLite/Markdown Memory、有效捕获、Task、Handoff、Git 同步与真实 Host 证据闭环的目标设计、实施细节和 TODO
owner: maintainers
status: proposed
updated: 2026-11-30
---

# Kyrbis 当前版本最终优化方案

> 本文是独立的实施设计提案，不是当前能力声明，也不修改或替代 `2026-11-28-optimization-and-research-roadmap.md`。
>
> 调研基线：`develop@9817d0bffda4700f444f57ba6027d31c3c6bf6de`（`refactor!: centralize project memory and remove legacy protocols`）及其当时工作树。
>
> 执行起点：2026-11-29，`develop@a5e3403c584748bdeb784ae254545228fde8b02b`；产品与 owner 路径已更新为 Kyrbis、`packages/krx`、`krx-harness` 和 `bin/krx.mjs`。2026-11-30 起评测 Owner 统一位于 `packages/evaluation`，测试按被测模块就近组织；执行证据中的旧路径保持当时原貌。本文中的新 schema、命令、字段和验收结果在对应执行证据追加前均为目标设计，不得视为已发布能力。

## 0. 最终决策

本迭代只做一件事：**把当前版本收敛为有效记录可捕获、可查询、可复核、可隔离、可恢复、可验收、可证明的 Personal Harness 正式版本。**

Memory 采用 SQLite 管结构化元数据、当前画像和路由索引，Markdown 管叙事正文，规范化 JSON + Markdown portable bundle 管 Git 跨机器同步。先解决有效捕获覆盖率和写入可达性，再完成证据质量、生命周期治理与相关性召回；不以增加低价值文件数冒充 Memory 改善。

采用直接破坏性更新，不编写任何历史版本兼容、迁移或过渡代码。

### 0.1 破坏性更新硬约束

1. Runtime 只读取本方案定义的新一代 schema；旧 schema 一律返回稳定的 `unsupported-schema` 错误。
2. 不提供 migration/upgrader、旧格式 reader、双读、双写、格式转换、fallback、deprecated alias、兼容开关、过渡状态或静默修复。
3. 旧安装记录、Task、Memory、backup bundle、sync base 和 Eval artifact 不升级、不导入、不转换、不自动删除。
4. 旧数据由用户在产品外自行备份、阅读、改写或归档；Kyrbis 不代为处理，也不通过脚本批量转换。
5. 新版本只支持 clean install，不支持旧版本 in-place upgrade。发现旧安装记录时停止写入，提示使用旧版本先卸载或由用户手工整理目标目录。
6. 只保留“拒绝旧格式”的负向测试，不保留“旧格式仍可工作”的兼容测试。
7. 派生索引和缓存不是用户事实源，可以按新格式直接废弃并显式重建；这不属于数据迁移。
8. 文档、CLI、schema、模板、测试和发布说明同时切换，禁止出现代码已破坏更新而文档仍声称支持旧行为的漂移。

### 0.2 “最终优化迭代”的含义

“最终”指本方案列出的核心范围全部完成并通过验收，而不是继续堆叠长期研究项。以下能力明确不进入本迭代：

- 通用 Agent Runtime、Policy Engine、云端控制面；
- 向量数据库、图数据库、自动 Dreamer、daemon、多 Agent 调度；
- SQLite FTS5 替换全文搜索、向量检索、ORM、通用后台队列；
- 直接 Git 同步 SQLite/WAL/SHM、多节点实时数据库复制或自动冲突合并；
- Handoff 自动 lease/接管/fencing；
- 第二个 Host transport、更多 Backup Provider；
- 自动规则提升、模型自批验收、LLM 整份重写托管文档；
- 任何历史版本兼容层。

## 1. 目标产品契约

### 1.1 保持不变的产品边界

Kyrbis 仍是**跨 Host 的 Personal Harness 分发与工作状态控制层**：

- 外层 `packages/cli/src/` 负责 Host Adapter、安装事务、SafePath、备份和恢复；
- 内层 `packages/krx/src/` 负责宿主中立的 Guidance、Memory、Task、Handoff、Evidence 和 Search；
- Host 负责模型循环、工具、权限、sandbox、认证和成本；
- 项目 Memory 继续使用 ADR-0005 的单一中央 store，不恢复 checkout 双副本。
- 每个 global/project Memory root 分别拥有一份 SQLite；不建立包含所有项目的单体数据库，不把 SQLite 放入 checkout、projection 或 Git。
- SQLite 是设备内 Memory 管理元数据的唯一事实源，Markdown 是对应叙事正文的唯一事实源；这里的事实源仅指 Memory 内部存储，不把 Memory 提升为代码、测试或用户意图的权威来源。
- Git 只同步由 Runtime 确定性生成的 portable bundle；SQLite、WAL、SHM、搜索缓存、锁和本机验证状态不进入 bundle。
- 下一期 Host 默认支持列表优先直接使用 skills-cli 的 canonical Agent ID；DeepSeek Harness 按用户最新决定作为显式扩展，通过官方 `~/.agents` 共享目录获得 Skill 安装能力。Skill 安装与 always-on instruction 写入仍是两个独立事务，skills-cli 的候选注册表不等于 Kyrbis 的支持承诺。
- `--agent all` 只选择通过全局 AGENTS.md 与全局 Skill 双准入的默认集合；Claude Code、Cursor 和其他特殊适配不得被隐式纳入。

### 1.2 最终验收结果

| 目标 | 最终可观察结果 |
| --- | --- |
| 可有效捕获 | 明确长期偏好、项目约束、昂贵发现和可复用失败能进入候选；每次 discovery/write/skip/failure 都有有界 reasonCode 统计，且不以文件总量作为价值指标 |
| 可复核 | Memory 能追到当前来源；正文、`source-refs` 或外部来源漂移都会使旧验证失效 |
| 可隔离 | project containment 与 relevance 注入过滤分离，检索、缓存、后台维护和导出遵守各自语义；各 Memory root 使用独立 SQLite |
| 可恢复 | SQLite/Markdown 崩溃后有确定性恢复路径；新会话能恢复目标、证据和唯一 nextAction；Handoff 支持 offer、accept、ack 和人工恢复 |
| 可同步 | Git 仅携带规范化元数据 JSON 与 Markdown；按记录三方比较，冲突不静默覆盖，SQLite 与本机索引可重建 |
| 可验收 | acceptance 预绑定 verifier，完成只接受当前机械证据；未预绑定或已漂移的命令不得通过，语义相关性由受信验收定义者负责 |
| 可证明 | 有 Codex 续接、Guidance 效率和分发层基线；最终候选有确定性门禁和真实 Codex 证据 |
| 可删除 | forget 能处理 SQLite 行、正文、引用、派生索引、缓存、staging、restore 和 sync base 中的目标对象 |
| 可维护 | brief 通过有界 SQL 查询获得元数据，不再逐文件解析 frontmatter；不存在 DB/frontmatter 双写、旧协议和无消费者字段 |
| 可分发 | 默认 Host 集合使用 skills-cli canonical ID（DeepSeek 为显式共享目录扩展），并逐宿主证明全局 AGENTS.md 与全局 Skill 安装契约；默认支持、特殊适配和真实 Host 验证状态不混淆 |

### 1.3 双门禁

1. **正确性/安全门禁**：所有变更必须通过 schema、路径、权限、负向测试、回滚和故障恢复，不等待收益 A/B。
2. **价值/成本门禁**：智能或体验增强必须相对无 Memory、简单全文和当前 Harness，在 matched-budget、held-out 任务上证明收益并报告成本。

只有 Codex 可执行时，只形成限定 Codex/模型/版本的单 Host 结果；其它 Host 保持 `not-measured/inconclusive`。

## 2. 当前缺口与优化对应关系

| 当前缺口 | 最终改造 |
| --- | --- |
| Memory 元数据字段多、正文短、启动需要扫描 frontmatter，捕获和维护又缺少关系查询 | 每个 Memory root 使用 SQLite 管元数据、画像与派生路由；Markdown 只保留最小身份和正文，禁止双写双读 |
| 候选发现主要覆盖评审偏好和 Task acceptance，通用技术、语言、项目约束与 finding/experience 没有稳定入口 | 建立稳定维度注册表与分类候选发现，覆盖 communication、engineering、interests、personal、项目 input 和高价值 finding/experience |
| 捕获结果不可观察，无法区分没有发现、资格跳过、writer 未调用、布局拒绝和索引缺失 | 新增有界 capture events 与只读 `memory status --json`，按 outcome/reasonCode/kind/status/core 可达率统计 |
| 当前画像只有少量条目，Global Core 只允许画像，已有跨项目 lesson 没有主动路由 | 当前画像进入 SQLite；新增独立 global shared finding 层和派生 Core 路由，不把共享经验塞进画像 |
| 项目旧 `.agent-docs` 实体目录会被中央 store writer 机械拒绝 | 保持 fail-closed；clean install 只创建中央 SQLite/Markdown 布局，旧目录不读取、不迁移、不删除 |
| `scope` 主要是元数据，缺少稳定消费者，且授权与相关性混用 | 直接替换为 namespace/relevance 两层新契约，旧字段不读取 |
| `source-refs` 主要检查存在性，没有内容新鲜度 | 新增 Source Anchor、canonical contentDigest 和来源 observedDigest |
| capture eligibility 没有成为固定自动路径的机械前置 | 自动路径统一先评估再写 proposal；自报 origin/source/authorized 不扩权 |
| Task acceptance 只绑 criterion ID，命令可与语义无关 | Task v4 预绑定 criterion verifier，并增加 blockedBy/ready；预绑定只防止换命令，不把自由文本语义机械化的额外责任隐去 |
| Handoff 只有 generation/锁，缺少非消耗 offer、ack 和响应丢失恢复 | 新增最小 accept record、幂等 accept/ack 和人工 release/reset |
| 真实 PreCompact/SessionEnd 依赖 Prompt 时机 | 先做确定性 signal receipt；只有官方 Codex 能力成立才安装受管 hook |
| restore 在目标缺失时 create，可能绕过删除意图 | backup v2 增加删除身份，restore 默认 conflict；无身份时明确披露 |
| Git 无法合并 SQLite 二进制，且只复制 Markdown 会丢失 DB 中的元数据 | bundle 同步逐记录规范化 JSON + Markdown 和 contentDigest；保留设备分支、sync base、proposal/apply 和 tombstone |
| brief 只限制条目数量，仍展开大对象并执行完整维护 | 直接替换 brief 输出结构和读取路径，分别设置输出/计算预算 |
| 现有 route corpus 不覆盖长元评审 | 复用并扩充 deterministic corpus，新增 held-out 长输入 |
| 文档仍有迁移/legacy 表述 | 全部改为当前单格式和直接拒绝旧格式，删除过渡语义 |
| 只有 Codex transport 为 executable，且现有 Agent 名称/别名与 skills-cli 不一致 | 默认支持集合扩展到全部通过双准入的 skills-cli Agent，统一 canonical ID，并显式加入 DeepSeek 共享目录扩展；真实行为仍只声明已实测 Host，其它默认 Host 保持 not-measured |

### 2.1 Memory 调研基线

以下只证明 2026-11-28 旧布局与当前工作树中的问题，不是新实现结果，也不作为长期数量目标：

| 观测 | 当前证据 | 对方案的约束 |
| --- | --- | --- |
| 当前画像 | 仅 1 条 `coding.library-preference`；评审类明确偏好可被发现，但 HTTP 库、跨任务中文和项目测试约束的实测候选为空 | 先扩大稳定维度与项目候选覆盖，单次中文正确地不产生候选 |
| Global Memory | root 共 4 份文件，Core 只有 `memory:profile`；已有 `bohrium-qa-module-lesson.md` 但没有主动路由 | 增加独立 shared finding 与派生 Core，不把经验塞进画像 |
| 项目 Memory | 最新只读检查为 143 份文件且结构有效，说明绝对文件数不是唯一问题 | 以有效候选写入率、当前有用内容和 Core 可达率衡量，而非文件总量 |
| 维护积压 | 最新 maintenance 为 73 个候选：36 stale、7 expired、6 duplicate、5 unindexed、16 fact-source、3 input-review | 扩大捕获同时保留来源、去重、复核与生命周期门禁 |
| 项目写入布局 | 当前 checkout `.agent-docs` 为实体目录，新中央 store writer 将其视为占用并拒绝 | clean install 只接受受管中央布局；不自动迁移或删除旧目录 |
| Metadata/body 比 | 2026-11-29 旧布局 165 份 frontmatter 文档：metadata 143,120 bytes、body 453,814 bytes；47 份文档的 metadata 大于正文，文档中位比 0.664 | 证明短正文记录的元数据开销真实存在，但聚合比 0.315，不以极端个例代替分布 |
| 捕获历史 | 当前没有 capture event 流，历史 accepted/written/skipped 比率为 `not-measured`，不是零 | 新事件流必须先建立可信基线，再比较捕获覆盖改善 |
| 行为证据 | 尚无最终候选的真实 Host Memory 行为记录 | 文件/DB 计数不能替代真实捕获、遵循与跨会话 Eval |

## 3. 新一代数据契约

### 3.1 版本与旧数据处理

| 对象 | 新目标 | 旧对象处理 |
| --- | --- | --- |
| Install record | schema 4 | 其他版本拒绝安装/恢复/卸载，保留原文件不动 |
| Task | schema 4 | 非 v4 文件使所在 Task store 失败，不读取、不迁移 |
| Memory 基础及 typed metadata | 统一 `schemaVersion: 2`，取消 input/finding/experience/purpose 二级版本字段；结构化字段存入 SQLite | 任一不支持记录使对应 Memory root 失败，不跳过、不修补 |
| Memory SQLite | `PRAGMA user_version = 2`，每 root 一份 | 版本不匹配、integrity 失败或布局不受管即 fail-closed，不自动重建权威元数据 |
| Memory Markdown body | `schemaVersion: 2` + 稳定 `memoryId`，其余正文不带管理 frontmatter | 旧 frontmatter 文档不读取、不导入；保留原文件不动 |
| Current profile | SQLite `profile_entries` schema 2 | 旧 `profile.md` 不读取、不迁移；不生成第二份可写画像 |
| Portable Memory record | schema 2，逐记录规范化 JSON + Markdown | 旧 bundle 或缺少元数据/正文的记录拒绝 inspect/restore/sync |
| Source verification | schema 1，新对象 | 无 record 或换 workspace 即为 unverified |
| Handoff accept | schema 1，新对象 | 无 accept record 时只读 offer；不补写历史 episode |
| Backup bundle | schema 2 | 旧 bundle 拒绝 inspect/restore/sync |
| Sync base | schema 2 | 旧 base 拒绝同步；用户显式初始化新 base，内容不迁移 |
| Search index | 新 format/policy | 旧索引直接失效，显式重建 |
| Host Eval | 保持当前 run 6 / suite 2，除非对应契约另有变更 | 非当前版本直接拒绝，不设置升级器 |
| ProjectBinding | 当前结构不变 | 仅支持 ADR-0005 的中央 binding，不增加 legacy 分支 |

统一错误只包含：`artifact`、`foundVersion`、`expectedVersion`、`reasonCode`、`nextAction`。不得附带原文、secret、绝对敏感路径或“已自动修复”的误导信息。

### 3.2 Task v4

```json
{
  "schemaVersion": 4,
  "id": "task-example",
  "objective": "Complete one verifiable increment",
  "status": "in_progress",
  "projectId": "prj_...",
  "workspaceId": "ws_...",
  "created": "2026-11-28T00:00:00Z",
  "updated": "2026-11-28T00:00:00Z",
  "nextAction": "Run the focused verifier",
  "baseline": {
    "branch": "develop",
    "head": "9817d0bffda4",
    "dirty": true
  },
  "blockedBy": [],
  "acceptance": [
    {
      "id": "criterion-1",
      "description": "Focused regression confirms current behavior",
      "verifier": {
        "kind": "command",
        "command": "pnpm",
        "args": ["exec", "vitest", "run", "path/to/test.ts"],
        "scopes": ["packages/krx/src"]
      },
      "status": "pending",
      "evidence": []
    }
  ],
  "checkpoints": []
}
```

规则：

- acceptance 在 `task init/plan` 时固定 verifier；`task verify` 必须执行同一 command、args 和 scopes。
- criterion 描述、verifier 或 scope 改变都会使旧证据失效。
- `complete` 仍只接受当前 Harness 产生的机械 `passed`，绑定 task/criterion、HEAD、workspace 和 scope freshness。
- **预绑定只证明验证时未换命令，不证明命令与自由文本 criterion 语义相关。**自由文本验收的语义由创建计划的用户/CI 负责；Agent 自行给出的命令只能是验收 proposal。需要机械语义保证时，必须使用结构型 predicate（如 JSON 解析、精确文件 digest、受管 fixture 的独立 oracle）或由用户/CI 明确拥有的 verifier，不能用任意退出 0 命令替代。
- 不增加 review-only 完成通道。无法机械判定的验收保持 pending/inconclusive，或由用户/CI 提供确定 verifier。
- `blockedBy` 只做任务依赖：缺失、自依赖、环和非法跨项目引用 fail-closed。
- `ready` 是纯派生查询，不自动启动任务、不继承上游证据，也不引入多 Agent 调度。
- v3 及更早 Task 直接拒绝，无转换、无导入、无旧证据保留。

### 3.3 Memory SQLite/Markdown storage 与 schema 2

#### 3.3.1 布局与事实源

每个 global/project Memory root 使用以下受管布局；路径只用于说明逻辑结构，实际根目录仍由 global state 或 ADR-0005 中央 binding 决定：

```text
<memory-root>/
├─ metadata.sqlite
├─ content/
│  └─ <namespace>/<memory-id>.md
├─ staging/
└─ recovery/
```

- SQLite 管理 `title`、`description`、kind、status、owners、namespace、disclosure、relevance、source refs、生命周期、当前画像和 Core 路由元数据；Markdown 只管理结论、证据、应用方式、过程和恢复说明等叙事正文。
- Markdown 仅保留以下身份 frontmatter。`memoryId` 是跨设备稳定 UUID/等效随机 ID，不使用 SQLite rowid、文件路径或自增序号作为同步身份：

  ```yaml
  ---
  schemaVersion: 2
  memoryId: mem_example
  ---
  ```

- DB 行与正文身份重复只用于交叉校验，不构成两套可独立修改的元数据。普通命令不提供直接编辑 frontmatter 的路径；手工改动会使 digest/identity 校验失败。
- `core_entries`、SQL 索引、搜索缓存和推荐结果均为派生投影，可从 canonical metadata 重建。Core 所需共享语义保存在 `memory_documents`，不另设一份需要同步的 Core 正文。
- 不生成可写 `core.md` 或 `profile.md` 兼容视图。审计导出只读，bootstrap 和 writer 绝不回读导出物。
- 旧 `.agent-docs` 实体目录、旧 global Memory、旧 `profile.md` 和旧 frontmatter 一律不自动接管；clean install 只创建新布局，既有路径被占用时返回 `layout-occupied`。
- DB、WAL/SHM、正文、staging 和 recovery 必须位于受管 root 内并通过 SafePath/non-linked regular file 校验；在支持 POSIX mode 的平台 root 为 0700、文件为 0600。WAL/SHM 只供本机 SQLite 使用，不作为可独立恢复的事实源。

#### 3.3.2 SQLite 表与统一 metadata

最小表集合如下，不引入 ORM 或通用 JSON 文档数据库：

| 表 | 必备职责 |
| --- | --- |
| `memory_documents` | memoryId、bodyPath、type、kind、status、title、summary、namespace、disclosure、relevance、createdAt、updatedAt、expiresAt、semanticDigest、contentDigest、revision |
| `memory_sources` | memoryId、sourceRef、sourceProject、anchor 摘要；外部 observedDigest 和 fresh 状态仍属于本机 verification，不作为共享 fresh 事实 |
| `memory_links` | derived-from、supersedes、superseded-by，使用 memoryId 外键 |
| `core_entries` | 由 metadata 派生的路由、排序和读取说明投影，可整体重建 |
| `profile_entries` | 当前画像 key、value、evidence、confidence、sourceRef、createdAt、updatedAt；`UNIQUE(key)` |
| `capture_events` | 由设备级诊断事件流派生的有界 discovery/capture 查询投影，不保存原始 Prompt |
| `deletion_controls` | 经授权、幂等 ingestion 的非正文 tombstone 与防复活约束，独立于 Memory record apply |
| `handoff_claims` | 本机 offer/accept/ack/release、generation、owner 和 claimId；与派生 Core 在同一 SQLite 事务中更新，不同步 |
| `storage_operations` | SQLite/Markdown 跨资源写入的同步恢复记录，不是后台任务队列 |

所有 JSON 与 SQLite 记录统一使用 `schemaVersion: 2`。Memory 不再并存 `input-schema-version`、`finding-schema-version`、`experience-schema-version` 和 `document-purpose-schema-version`；typed 校验由 `type`、`memory-kind` 和对应 schema 分支决定。

`memory_documents` 的逻辑 metadata 至少包含：

```json
{
  "schemaVersion": 2,
  "memoryId": "mem_example",
  "type": "finding",
  "kind": "distilled",
  "status": "active",
  "namespace": "project:prj_...",
  "disclosure": "project",
  "relevance": {
    "paths": ["packages/krx/src"],
    "workstreams": ["task-example"],
    "sessions": []
  },
  "bodyPath": "content/project-prj/mem_example.md",
  "semanticDigest": "sha256:...",
  "contentDigest": "sha256:...",
  "revision": 1
}
```

- `namespace` 是 project/global containment，不是本地恶意进程的权限证明。
- `disclosure` 只能是 `project`、`shared` 或 `deny`。`shared` 只允许 global shared finding；`deny` 只能由用户显式命令或 CI 拥有的策略设置，不能由 Memory 正文或 Agent 自报生成。
- `relevance` 只控制候选生成和自动注入，不决定用户是否有权读取文件。
- project namespace、memoryId 与 kind 进入存储唯一约束；path 是否进入结论 digest 由语义适用性决定。
- mutation/proposal digest 包含 namespace、relevance、disclosure、metadata revision 和 contentDigest；任一变化使旧提案失效。
- 每个连接启用 `foreign_keys=ON`、WAL 和明确的 synchronous 策略；写事务使用 `BEGIN IMMEDIATE`。`busy_timeout` 只处理 SQLite 内部等待，不能替代现有 Memory root 锁。
- `PRAGMA user_version` 是唯一 DB schema 版本；不支持版本直接返回 `unsupported-schema`，不执行 SQLite migration、双读或自动修复。
- 驱动优先评估 Node 支持版本内的 `node:sqlite` 同步 API。T00 必须验证 Node 22.20/24 的事务、WAL、foreign key、备份/快照和打包行为；若不满足，先单独决定是否采用成熟预构建 SQLite 库，再冻结唯一驱动。Runtime 不做多驱动动态 fallback。

#### 3.3.3 当前画像与 global shared finding

当前画像全部进入 `profile_entries`，不是一部分在 DB、一部分在 Markdown：

- key 使用稳定维度注册表，至少覆盖 `identity.*`、`communication.*`、`engineering.*`、`interests.*`、`personal.*`；同一 key 只有一条当前结论，最多 32 条。
- 只有用户明确表达跨任务默认或明确纠正旧画像，且评估为 `explicit/high` 时才自动原位 upsert；observed/inferred 只形成 proposal。单次语言、项目约束、任务目标和第三方示例不得进入全局画像。
- 更新必须保留 sourceRef、证据等级和更新时间；冲突不能判定时保持 pending 或请求确认，不按时间戳静默覆盖。
- bootstrap 首次动作改为有界读取 global SQLite 的当前画像；不再读取 `profile.md`。pause、forget、capacity 和 conflict 语义保持不变。
- 全局共享经验使用独立 `global:shared` namespace + `shared` disclosure，类型为 finding/experience，并保留 sourceProject、sourceRefs、relevance、verification 状态。它不是画像，也不是通用全局聊天库。
- 派生 Global Core 可以路由 User Profile 与 Shared Findings；已有跨项目 lesson 只有按新 schema 重新写入后才能进入，不能靠读取旧文件或放宽校验自动导入。

#### 3.3.4 SQLite/Markdown 写入与崩溃恢复

SQLite 事务和文件系统 rename 之间不存在天然原子性，不得声称跨二者 ACID。所有 typed writer 统一经过新的 `writeValidated`：

```text
持有 Memory root 锁
→ 校验 DB schema/integrity、SafePath、secret、目标 revision 和 pre-image
→ 正文写入 staging，计算 digest，并 fsync staging/pre-image
→ DB 事务记录 storage_operations(prepared) 与恢复所需 identity/digest
→ 原子替换 Markdown，fsync 受管目录，记录 body-replaced
→ DB 事务提交 memory_documents/sources/links、派生 Core 失效和 metadata-committed
→ 在 pre-image 仍保留时执行最小 memory check
→ DB 事务标记 committed
→ 清理 staging/pre-image 并再次校验清理结果
```

- `prepared → body-replaced → metadata-committed → committed` 是可恢复阶段；rename 与 phase 更新之间若发生崩溃，recover 通过路径和 digest 判别实际阶段。metadata commit 是回滚分界点：此前可恢复 pre-image 并中止；此后不得反向 rollback 或恢复旧正文，只能返回 recovery-required 并验证、roll-forward。
- metadata commit 后 check 失败返回 `committed-but-check-failed`，保留 pre-image 和现场；committed 后清理失败返回 `committed-cleanup-required`。两者都不能报告成“未写入”，也不能为了消除错误而删除新正文。
- 后续只读命令遇到未完成操作返回 `storage-inconsistent/recovery-required`，不把 orphan 正文当作 active Memory，也不静默修复。
- 显式 recover 只接受相同 operationId、路径、pre-image 和 digest：metadata 未提交时可按记录恢复 pre-image；已提交时只在 DB/正文一致性验证通过后完成 committed 与清理。身份漂移、人工修改或未知 phase 一律 blocked。
- 进程崩溃 fault-injection 与 OS/断电持久性分开声明。支持 fsync 的 POSIX 文件系统按 staging、pre-image、目录项和 SQLite `synchronous=FULL` 顺序验证持久化设计；无法提供所需目录/fsync 语义的平台返回 `durability-degraded`，不得声称同等断电保证。
- 每个 `memory_documents` 行必须恰好对应一份同 memoryId 的 Markdown，正文 digest 必须匹配；active 行还必须满足 Core/显式搜索可达契约。orphan content、missing content、非规范路径、symlink/hardlink、异常 staging 均使 writer fail-closed。
- `memory check` 增加 SQLite integrity、foreign key、schema、DB/正文身份与 digest、core 可达性和恢复现场检查。检查只读；修复只能走显式 recover。
- Git/Backup export 在同一 Memory root 锁与 SQLite 一致读快照中生成 portable bundle，不复制运行中的 DB/WAL/SHM。需要本机备份时使用同一 portable export；full backup 仍需显式敏感历史授权。

### 3.4 Source verification schema 1

```json
{
  "schemaVersion": 1,
  "memoryId": "mem_example",
  "contentDigest": "sha256:...",
  "projectId": "prj_...",
  "workspaceId": "ws_...",
  "anchors": [
    {
      "kind": "file",
      "ref": "packages/krx/src/lib/example.ts",
      "observedDigest": "sha256:..."
    }
  ],
  "state": "fresh",
  "verifiedAt": "2026-11-28T00:00:00Z",
  "evidenceRef": "evidence:..."
}
```

三种 digest 不得混用：

| 字段 | 用途 |
| --- | --- |
| `finding-digest` / `experience-digest` | kind + 规范化结论的语义身份、去重和 durable sync |
| `contentDigest` | 先移除 `contentDigest` 字段自身，再对 canonical shared metadata（含 `source-refs`、namespace、relevance、disclosure）与 Markdown 正文计算；同时作为 portable record 的三方同步 digest。另排除本机 revision、parentContentDigest、storage operation、verification、capture event 和派生 Core |
| `anchors[].observedDigest` | 外部来源文件的精确版本 |

复核流程：

```text
核对 record.workspaceId 与当前 binding 精确一致
  → 重算 contentDigest
  → 当前 source-refs 与 anchors 集合精确匹配
  → 重算外部 observedDigest
  → 全部一致才允许 fresh
  → workspace 或任一内容/引用漂移都使旧验证失效并生成复核候选
```

- 正文或语义 metadata 变化、来源集合变化、外部来源变化都不能继承 `fresh`。
- 代码变化只产生复核候选，不自动判错、删除或改写。
- 无 anchor 的对象保持 unverified；不可读、越界或预算耗尽返回 inconclusive/stale。
- verification record 保存在本地 evidence，不同步。record 必须包含 workspaceId 并与当前 binding 精确匹配；即使 projectId、正文和来源 digest 全部相同，换 workspace 后仍默认 unverified，这是安全默认，不是数据丢失。
- `corroborate` 只累计独立来源，同一会话的重复转述不增加证明数。

### 3.5 Handoff accept schema 1

```json
{
  "schemaVersion": 1,
  "sessionBase": "host-thread-42",
  "handoffGeneration": 2,
  "ownerSession": "new-session-id",
  "claimId": "claim_...",
  "state": "accepted",
  "acceptedAt": "2026-11-28T00:00:00Z",
  "acknowledgedAt": null
}
```

首期只实现：

1. 非消耗 offer，只含 Handoff ID、来源、年龄和 relevance，不含正文。
2. accept 在 workstream 锁内原子 CAS，将 open 改为 accepted；owner/scope 条件在同一操作中检查。
3. accept 使用稳定 claimId；响应丢失时同一 owner 可幂等重取，其他 owner 不能读取正文。
4. ack 在恢复上下文确认交付后写入；accept、ack、release 使用本机 `handoff_claims`，并与派生 Core 更新在同一 owning SQLite transaction 内重查 owner。active Task 仍在独立 Task store，不在此事务中形成第二份状态。
5. accept 后、ack 前崩溃可由同一 owner 恢复；换 owner 必须人工 release/reset，不自动接管。
6. 只读 recovery brief 不消费 Handoff，accept record 不修改 Task 状态。

不实现自动 lease、fencing 或超时接管，也不宣称 exactly-once。

### 3.6 Portable Backup bundle 与 Git sync schema 2

#### 3.6.1 Git 同步边界

Git 只同步 Runtime 生成的文本 portable bundle，不同步数据库本体：

```text
设备内 SQLite metadata + Markdown body
  → Memory 锁内确定性 export
  → manifest + 逐记录 metadata JSON + Markdown + deletion controls
  → inspect
  → devices/<deviceId>/main 普通 push
  → 另一设备物化并 inspect
  → pull-only proposal / apply
  → SQLite + Markdown writeValidated
  → 重建派生 Core/索引，保持 unverified
```

禁止将 `metadata.sqlite`、WAL、SHM、SQLite `.dump`、rowid、锁、搜索缓存、本机 capture events 或 verification record 放进 bundle。raw SQLite 备份和跨机器记录同步是两个用例，本迭代只以 locked portable export 作为支持的备份/同步格式。

保留当前设备分支和 non-fast-forward 失败策略，不引入自动 Git merge、force push、共享分支并发写或 last-write-wins。bundle 只由 export 生成，不作为另一套可手工编辑的 Memory 格式。

#### 3.6.2 逐记录 portable schema

每份 Memory 由一对资源组成，避免把全部元数据塞进单一 manifest 而产生整库冲突：

```text
resources/
├─ records/<namespace-id>/<memory-id>.json
├─ content/<namespace-id>/<memory-id>.md
├─ profiles/<dimension-key>.json
└─ control/deletions.json
```

metadata JSON 采用 canonical key 排序、UTF-8、NFC、规范数组顺序和末尾换行，至少包含 schemaVersion、memoryId、typed identity、kind/status、namespace/disclosure/relevance、sourceRefs、createdAt/updatedAt、bodyPath、semanticDigest、parentContentDigest 和 contentDigest。`namespace-id` 使用 schema 定义的 portable 安全编码，不能直接展开含冒号或分隔符的原始 namespace。manifest 继续记录每个资源的 path/role/bytes/sha256，并以 metadata + body 全集计算 sourceDigest/bundleDigest。

- `contentDigest` 的输入是**移除 `contentDigest` 字段自身后**的 canonical shared metadata 与正文，禁止自引用；本机 revision、parentContentDigest 和派生状态也不进入输入。它是 base/local/remote 三方比较单位，不能只比较 Markdown，否则元数据修改会丢失。本机 revision 只用于 CAS，不进入 portable record，避免接收端 apply 后产生新的同步漂移。
- Memory 与 profile 共用同一 digest 排除规则，并冻结跨实现 golden vectors：同输入必须得到同 digest，改变正文或任一共享 metadata 必须改变 digest，只改变本机 revision/verification/parentContentDigest 不得改变 digest。
- semanticDigest 继续负责 kind + 规范化结论的去重身份；contentDigest 负责具体版本；外部 observedDigest 只负责来源新鲜度，三者不得混用。
- `core_entries` 不同步。shared relevance 和路由说明随 metadata 传输，接收端从 canonical metadata 重建 Core 和 SQL 索引。
- bundle 默认仍只选择 durable Memory、关闭历史和 transfer brief；full backup 必须包含对应 metadata JSON，不能只复制正文。
- active Task、Handoff accept、当前 evidence、verification record 和旧验收不进入自动合并。active Task 只通过 transfer schema 2 创建新的本地 Task：完整携带 criterion 与预绑定 verifier，重新生成 projectId/workspaceId/baseline，重置所有 acceptance 为 pending 并清空 evidence。
- 项目 backup 不隐式包含 global profile 或 global shared finding。全局同步使用独立 global bundle 和显式 `--include-profile`；画像条目、shared finding 与敏感历史分别列示内容类别、执行 secret 检查并要求相应授权。
- 当前画像没有叙事正文，使用逐 key 的 `profiles/<dimension-key>.json` portable record，包含 schemaVersion、key、value、evidence、confidence、sourceRef、parentContentDigest 和 contentDigest；此处 contentDigest 只对移除 digest 字段自身后的 canonical profile record 计算，不生成空 Markdown，也不包含本机 CAS revision 或 parentContentDigest。路径中的 dimension key 同样使用 portable 安全编码。

#### 3.6.3 三方冲突与删除

sync base 分别保存本机已确认 published bundle 和已 finalized applied bundle 的 device/branch/bundle identity、memoryId/profile key、typed identity、parentContentDigest、contentDigest 和 canonical resource identity。每个 portable record 的 parentContentDigest 指向其直接祖先版本，但不进入自身 contentDigest。

apply 前重新 inspect bundle，并在 Memory 锁内先按稳定 memoryId/profile key 查找 local、可信 published/applied base 和 deletion control，再按以下顺序判定，不能让 parent 为空的特殊规则抢先覆盖三方矩阵：

1. 先执行 deletion/identity precheck：一边删除、一边修改或 identity/path 冲突 fail-closed；local 不存在但该身份已有 base 表示本地删除/状态缺口，不得借 initial-adoption 覆盖。
2. local contentDigest = remote 时直接 already-present。
3. remote contentDigest 等于该身份任一可信 base 时，local **存在且已变化**即为 local-ahead；这条规则同样适用于 parent 为空的 genesis remote 重放。
4. local 不存在且该身份没有任何可信 base 时，在 precheck 已通过的前提下进入下述显式 initial-adoption；此分支必须在非空 parent 的 base-unavailable 判定之前执行，才能接收新设备首次看到的 v2。
5. parentContentDigest 非空时，base 必须与该身份的可信 base entry 或当前 local 同 digest 版本精确匹配；local = base 且 remote 已变化才允许 update-fast-forward。声称的 parent 不存在于本机可信 base 时返回 base-unavailable，不能把未知祖先当成空 base。
6. parentContentDigest 为空且不存在可信 base 时，local 已存在同身份记录返回 local-untracked；local 不存在已由第 4 步处理，不自动 create。

| 状态 | 动作 |
| --- | --- |
| local contentDigest = remote | already-present |
| remote = 可信 base、local 存在且已变化（包括 genesis 重放） | local-ahead |
| local = base、remote 已变化 | update-fast-forward |
| local 不存在、该身份无 base、无 deletion control | 经显式 proposal 的 initial-adoption |
| 无可信 base、local 已存在同身份记录 | local-untracked conflict |
| 不符合 initial-adoption，parentContentDigest 非空且本机无可信对应 base | base-unavailable conflict |
| 两边都改变且不同 | both-changed conflict |
| 一边删除、一边修改 | deletion conflict |
| 同 memoryId/typed identity 出现在不同路径 | identity/path conflict |

`initial-adoption` 是新设备/空身份建立信任起点的显式路径：只在 local 不存在、该身份没有任何既有 base、无匹配 deletion control 时，经完整 bundle inspect 和单独列示的 proposal + yes 接收**当前 remote**，不要求 bundle 携带全部历史。它只证明用户接受了 inspected 当前版本，不声称 parent 历史已验证；控制记录存在时仍返回 deletion-conflict。记录提交后把当前 remote digest finalise 为 applied base，后续同步才使用普通 parent/base 矩阵。

- 冲突最小单位是完整 metadata + body 记录，不做字段级自动合并，不按 updatedAt 或机器时钟决定胜负。首版任一冲突仍使本次项目的 **Memory record apply** 整体拒绝；独立 deletion-control ingestion 的明确部分结果按下列规则报告，不伪装成记录也已 apply。
- 画像按稳定 key 定位、contentDigest 比较版本；同一 key 两边都改变时同样 conflict，禁止 last-write-wins。全局 shared finding 同样按 memoryId 定位、contentDigest 比较版本；semanticDigest 只用于去重和身份碰撞检查，不能代替版本比较。shared finding 不复制到各项目。
- apply 只经同一 proposalId + yes，在锁内通过 `writeValidated` 一次提交 metadata 与正文；成功后重建派生 Core、使全文索引失效，并将所有接收记录置为本机 unverified。
- 删除身份以非正文 tombstone 表示，包含 namespace、typed identity、parentContentDigest、contentDigest 和 deletedAt；不保存敏感正文，并评估 digest 字典泄漏。
- `control/deletions.json` 的 `kind: deletion-controls`、规范排序和 controlDigest 进入 manifest 与 sync-base allowlist，不混入 durable Memory 类型。
- deletion-control ingestion 是 proposal 中独立列示、独立幂等的授权阶段：使用相同 proposalId + controlDigest，先写入 `deletion_controls` 并验证，再进行 Memory record apply。即使 record apply 因冲突整体拒绝，也可返回明确的 `controls-applied/records-blocked` 部分结果；不得把它写成整体成功，且 rejected records 的 sync base 不推进。
- 相同 proposal/controlDigest 重放只返回既有控制结果；任何变化都要求新 proposal。ingestion 本身使用独立 storage operation 和恢复点，不能留下未受控半条 tombstone。
- restore/sync 遇到 tombstone 对应对象时默认 `deletion-conflict`，不 create；本地仍有正文时也冲突，远端 tombstone 不自动删除本地正文。目标缺失时，已 ingestion 的控制记录阻止后续 create；无删除身份时必须显示“无法识别旧备份复活风险”。
- sync base 只接受 schema 2。旧 base 不读取，用户显式初始化新 base 后才能启动新同步。本地/远端历史删除永远是独立授权，不随 forget 自动执行。

#### 3.6.4 Sync base 推进与 finalization

published base 与 applied base 分开推进，不能在同名状态里互相覆盖：

- **发布**：export 只创建 pending publication，不推进 base。只有普通 push 成功并确认远端 device branch commit 与 bundleDigest 后，才原子写入 published base 和 lastSuccess。push 失败、non-fast-forward 或 inspect 失败均不推进；push 响应丢失返回 inconclusive，先 fetch 核对远端，不能猜测成功。
- **接收**：deletion controls 按独立阶段落盘；Memory records 通过 writeValidated 提交后，才允许推进这些记录的 applied base。initial-adoption 同样只在当前 remote 已提交后，把该 remote digest finalise 为首个 applied base；record conflict、验证失败或 apply 中止不推进对应 base。
- **跨存储恢复**：Memory DB 与 per-device sync base 不声称一个原子事务。sync operation journal 持久记录 `records-committed → base-committed`；若 records 已提交而 base 尚未推进，重放只验证既有 record digest 并 finalise base，不重写正文、不重复 ingestion。
- **连续传递**：A 发布 v2、B 以 v2 为 parent 修改并发布 v3、A 再接收时，A 可用当前 local=v2 或可信 published base=v2 验证 parent，得到 fast-forward；若 A 也已修改，则 both-changed。B 自报的 parent 没有本地可信证据时，除非满足上述 local/base/control 全部为空的显式 initial-adoption，否则始终 base-unavailable。
- base 写入使用设备锁、规范 JSON 和原子替换，并绑定 deviceId、branch、remoteCommit、bundleId、sourceDigest/bundleDigest。更新 base 后必须重读校验；任何未知 phase 或 digest drift 都返回 recovery-required。

## 4. 模块优化细节

### 4.1 Guidance：输出与计算分别收敛

直接替换 brief 输出结构，不保留旧 JSON 形状：

```text
route
projectSummary { root, branch, head, dirty, workspaceDigest, statusCount }
taskSummaries[] { id, status, nextAction, acceptanceSummary, evidenceFreshness }
memoryRecommendations[] { reference, reasonCodes, requiresReverification }
scan / omitted / truncated / reasons
```

要求：

- project status 不再逐条展开；只保留计数、digest 和有界诊断入口。
- active Task 不展开全部 evidence/checkpoints，只保留当前验收摘要和精确读取指针。
- brief 初始输出硬上限为 32 KiB UTF-8 和 400 行；超限按字段优先级丢弃并返回明确 truncation，不输出超大 JSON。
- brief 的计算硬预算初始为：Memory 最多 256 行有界 SQL metadata 候选、8 条 recommendations，只有选中正文才读取且总计不超过 4 MiB；Task 4 份 ledger 且总计 1 MiB，status 原始输入 1 MiB，workspace digest 最多 5,000 个变化文件和 32 MiB 文件内容。任何超限都返回结构化 `budget-exhausted/inconclusive`，不得继续全表/全文扫描后伪装成普通空结果。
- bootstrap 通过 namespace/disclosure/relevance SQL 查询与派生 Core 获取候选，不再默认扫描 64 份 frontmatter；查询必须有 `LIMIT`、稳定排序、正确索引和 row/byte 预算，SQLite 不可用或恢复 pending 时返回明确 inconclusive，不能回退读取旧 Markdown 元数据。
- brief 不计算随后被省略的完整 maintenance。workspace digest 在状态/验收需要时只计算并共享一次。
- 时延、读取文件数和 digest 成本作为基准报告，不用机器相关的耗时单独充当机械门禁；机械门禁只接受上述确定性条目/字节预算和输出预算。
- `full` 是显式诊断入口，使用单独、显式且同样有界的预算，不与 brief 共享无界输出路径。
- clean/dirty、多 Task、1k/10k Memory 文档分别建立输出字节、读取文件数、启动时延、workspace digest 成本和工具调用基线。
- 复用现有 deterministic route corpus，增加长元评审、嵌套引用、多动作和中英混合 held-out，不重建评测框架。

### 4.2 Scope、Core 与 Search

- authorization/disclosure 在 SQL 候选生成和 ranking 前生效，显式空授权集合返回空结果；`shared` 只允许 global shared finding，不能被 project metadata 自报提升。
- relevance 在自动注入前生效；非匹配 Memory 不自动注入，但仍可在原 namespace 内显式搜索。
- Core 由 canonical metadata 确定性派生，支持 User Profile、项目 active work/input/distilled/handoff 与 Global Shared Findings 等各自合法类型；core_entries 只保存投影，不是第二份路由事实。
- cache key 包含 namespace、root kind、索引策略、disclosure 和 relevance policy；索引行身份包含 namespace、kind 与 memoryId。
- SQL metadata 过滤先于全文检索；全文索引只索引选中的 Markdown 正文，不复制权威元数据。`auto/fulltext/scan`、缓存损坏、索引重建和降级路径共享隔离测试。
- 不可读正文保留旧快照并返回 inconclusive；只有确认不存在才形成删除候选。DB 缺失/损坏不得回退到旧 frontmatter 或把正文孤立提升为 active。
- 最终注入只记录 memoryId、digest 和决策元数据，默认不保存 Prompt 正文。
- 保留 MiniSearch 和有界 scan，不在本迭代引入 SQLite FTS5、向量或图索引；中文分词和排序变化不得混入存储改造。

### 4.3 有效捕获、画像与 curation

#### 4.3.1 先扩大有效候选覆盖

候选发现不再只识别评审偏好和 Task acceptance，统一输出带 stable key/kind、namespace、evidence、confidence、sourceDigest 和 reasonCode 的结构化候选：

| 候选 | 典型内容 | 去向与门槛 |
| --- | --- | --- |
| `communication.*` | 跨任务语言、结论先行、表格与详略偏好 | 全局画像；只有 explicit/high 自动 upsert |
| `engineering.*` | 跨项目库选择、测试习惯、评审方式、模块边界 | 全局画像；使用稳定维度，不再固定写 `engineering.review-standard` |
| `interests.*` / `personal.*` | 持续研究方向、长期工作方式与约束 | 全局画像；不得推断敏感属性 |
| 项目长期约束 | 本仓测试、目录边界、验收和发布规则 | 项目 input/proposal，不进入全局画像 |
| 昂贵发现 | 排障根因、代码关系、来源难恢复的分析 | 项目 finding proposal/unverified |
| 可复用失败与修复 | 已验证的失败路径、恢复方式、负向经验 | 项目 experience proposal；满足 curation 后才 durable |

稳定维度注册表是代码与 schema 的共同契约，避免不同 Agent 为同一偏好创造不同 key。至少用以下正反例冻结行为：`以后 HTTP 请求优先使用 got`、`以后都用中文回答` 能产生对应全局画像候选；`这个仓库以后所有变更都先跑定向测试` 只产生项目候选；`这次请用中文回答` 不产生持久画像。

候选覆盖扩大不等于降低写入标准。一次性信息、可廉价恢复事实、权威事实重复、secret、无新信息和未经确认的推断仍须跳过或保持 proposal。

#### 4.3.2 固定 capture 路径与可观测性

固定自动 sidecar 路径依次执行：结构化本回合事实 → candidate discovery → eligibility → typed proposal/writer → memory check → 有界 capture event。没有 Host turn-end hook 时仍明确标记 Agent-guided，不冒充自动保证。

捕获事件使用独立于任何 Memory root 的设备级有界诊断事件流（例如 `state/memory-capture/events.jsonl`）作为审计事实源，SQLite `capture_events` 只是可重建查询投影。事件流用设备锁和原子写保护，先记录 discovery/outcome，再记录 writer 结果；因此 uninitialized、layout-occupied、storage-inconsistent、DB 损坏和 recovery pending 也能留下 reasonCode。Memory DB 可用时重建投影；不可用时 `memory status` 仍返回事件统计与 storageState，不读取正文。若设备诊断存储本身也不可写，只能在当前命令结果中显式返回 `capture-diagnostics-unavailable`，不得声称事件已持久化。

新增只读 `memory status --json`，至少返回：

```text
discoveryRuns / candidatesDiscovered
candidatesProposed / candidatesWritten / candidatesSkipped / candidatesFailed
skipReasons / failureReasons
documentsByKind / documentsByStatus / documentsByVerification
profileDimensions / profileCapacity
coreReachable / unindexedDocuments
storageState / captureWindow { since, truncated } / lastCaptureAt
```

reasonCode 至少区分 `no-candidate`、`one-shot`、`cheaply-recoverable`、`authoritative-duplicate`、`insufficient-evidence`、`not-explicit-high`、`uninitialized`、`layout-occupied`、`writer-unavailable`、`no-new-information`、`secret-detected`、`capacity-blocked`、`conflict` 和 `storage-inconsistent`。

诊断事件流与 `capture_events` 投影只保存 runId、namespace、candidateKind、candidateDigest、outcome、reasonCode、可选 memoryId 和时间；默认不保存原始 Prompt、正文或 tool arguments。事件按版本化条目/时间上限同步裁剪，不形成通用后台队列。`memory status` 聚合当前保留窗口并显式返回 since/truncated，裁剪后不得把窗口计数冒充历史总数；文档与画像当前总量直接查询 canonical tables。这些事件不进入 Git 同步。

有效记录数量以覆盖率衡量：明确偏好已有证据覆盖的维度、各类候选 accepted/written 比例、no-write 原因分布、active finding/experience 的 Core 可达率。空画像维度只表示没有合格证据，不视为必须填满的缺陷；不得设置“每天必须新增多少文件”之类诱导低质量记录的指标。

#### 4.3.3 权限与 curation 不变量

- 不增加 `--origin auto|explicit` 信任标签。origin、authorized、source、highValue 等自述仅作审计，不产生权限或 verified 状态。
- writer 自行重算路径、secret、schema、root、DB/正文一致性和可机械验证的 Task/Evidence；eligibility 通过不能绕过存储 preflight。
- 自动 LLM 只写 session episodic 或 proposal；长期 durable 由显式 curation/typed lifecycle 承接，promotion 永远只生成 proposal。
- 画像 explicit/high 自动 upsert 是独立窄通道，不允许它把项目事实、shared finding 或普通 observed 行为写成当前画像。shared finding 只能经显式 global typed curation writer 产生，并重新检查 disclosure/sourceProject/secret；项目自动候选不得自我提升为 shared。
- 自动路径的 enforced 只覆盖该代码路径，不声称 Agent 无法通过其它 CLI 绕过；没有 Host attestation 时整体仍是 guided/host-dependent。
- 本迭代只保留同步 maintenance/curation，不增加 daemon、通用后台队列或 Dreamer。数量覆盖稳定后，再以来源复核、去重、纠错和相关性 Eval 调整质量与召回。

### 4.4 Task 与 Handoff

- Task 负责目标、验收、依赖和当前证据；Handoff 只负责恢复快照，不成为第二份 Task 状态源。
- Handoff 的 next 必须与 Task nextAction 一致；没有 Task 时才允许独立恢复说明。
- accept 与 Task acceptance 相互独立，不能通过 accept 把 Task 标为完成。
- 只读恢复和显式人工 reset 优先于自动接管；自动 lease 不在本迭代实现。

### 4.5 Host signal

确定性顺序：

```text
Host signal
  → 保存最小 signal receipt、Task/Handoff 指针和 workspace identity
  → 已冻结 checkpoint 可恢复
  → 可选模型补充 decisions/open/next
  → typed writer 提交并验证
  → 最后推进消费 cursor
```

规则：

- 同一 signal ID 只有路径、命令和 digest 完全相同的 replay 才能 unchanged；任何变化都无 mutation 并返回 inconclusive/new-payload-required。
- 新 payload 路径不是新授权，只有新的 mutation identity 经 replay verify 才能执行。
- 模型不可用不影响已成功保存的确定性记录。
- 存储不可写时不保证 receipt/audit 存在，只能返回 `checkpoint-not-persisted/guided`，禁止声明恢复成功。
- Host 主会话可 fail-open，但本地写入与验证 fail-closed。
- 默认先核实 Codex 官方 PreCompact/SessionEnd、配置目标、版本和可自动化证据。核实失败则不安装 hook，最终版本只声明 guided fallback，不影响其它核心范围完成。
- 不新增第二个 Host transport。

### 4.6 Backup、restore 与 forget

按四个独立用例实现：

1. **forget plan（只读）**：列出目标 SQLite 行、画像 key、正文、core/source 引用、索引/cache/staging/recovery、旧 bundle、restore、sync base 和不可清除副本。
2. **forget apply（显式授权）**：删除或匿名化当前中央 store/全局 Memory 中的目标，并在同一 writeValidated 中处理 DB 与正文、清理派生世界；不处理旧 checkout Memory、binding 和旧 journal。
3. **Git export/sync**：只处理 inspected portable metadata + body，不复制 SQLite；冲突、删除和 verification 按第 3.6 节执行。
4. **restore/sync 防复活**：有 tombstone 时默认 conflict；无 tombstone 时披露无法识别，不能虚假保证。

普通 archive/supersede 不等于隐私擦除。Git 历史、不可变 bundle 和外部备份无法保证彻底删除时，必须逐项披露，不默认承诺可恢复。

### 4.7 Host Adapter、默认注册表、文档与发布

- Host 能力继续区分 installed、healthy、host-configured、transport-executable、host-verified、externally-attested。
- `skills@1.7.6` 的 79 个 Agent ID 是候选超集。固定其 registry digest（当前按表顺序规范化 ID JSON + LF 为 `sha256:202d94a2ddc7924d740686bb3c12e5cba78135b85daf3cf936b0698e5d946720`）；升级 skills 版本必须重新跑全量分类，不能沿用旧支持声明。默认支持必须同时具有全局 Skill 安装目标和宿主官方定义的用户全局 AGENTS.md 自动加载契约；项目级、手工 import、通用 `read:` 配置或要求 Kyrbis 修改 `context.fileName`/自定义指令目录均不算默认准入。
- 宿主原生全局 rules/steering 目录中的 AGENTS.md 若被默认 agent 自动加载，可以准入；首次 folder trust 是宿主安全流程，不视为额外指令配置。自定义 agent 需要额外 resources 时，只按默认 agent 的能力声明。
- 默认 Adapter 的公开 `name` 与 skills-cli Agent ID 完全相同，不增加 `kimi`、`kimi-code` 等别名。唯一例外是用户明确加入的 `deepseek`：registry 必须公开声明 `skillsAgentId: pi` 仅用于调用 skills-cli 安装到共享 `~/.agents/skills`，并附 DSH 官方发现证据；不得隐藏成通用 alias。`skillsAgentName()` 转换函数应删除，默认路径直接使用同名 ID，DeepSeek 只读该显式字段。
- Adapter registry 至少声明 `name`、`label`、`scope: global`、`instructionPath`、`instructionFormat: markdown`、`nativeRuleActivation: host-default`、全局 Skill 安装目标、官方证据 URL/核验日期。路径解析仍由外层 Adapter 负责，模板保持宿主中立。
- 默认 `--agent all`、能力列表、文档和 Eval adapter enum 使用同一默认集合；Claude Code、Cursor 按用户明确要求排除，其它未准入宿主也只能出现在明确命名的 special/unsupported 集合，不能被默认选中。显式排除不等于否定宿主的其它原生规则能力，特殊适配不等于 host-verified。
- 多 Agent 解析到同一指令路径时（如 `antigravity`/`antigravity-cli`），按 canonical target 去重，只写入一份普通文件并记录所有 peers；卸载/恢复只在无剩余 peer 时移除。共享 `~/.agents/skills` 等 Skill 目标也必须有同等引用保护。
- 新写入必须进入 owning store/transaction，复用 SafePath、锁、原子写、pre-image 和恢复协议。
- 更新 `architecture.md`、Task/Memory reference、ADR、CLI help、capability evidence、eval scenarios 和发布说明，删除所有“旧格式可迁移/可读取”的表述。
- ADR-0002/0003 的历史方案可保留为历史记录，但必须显著标注非当前契约，不得被当前实现或文档链接当成支持承诺。
- preflight 通过 AST/schema 检查禁止 legacy reader、双格式分支和未登记命令，不采用简单关键词匹配代替结构验证。

#### 4.7.1 下一期默认支持列表（48 个）

下表先按 `skills@1.7.6` 注册表顺序列出 47 个默认 Agent ID，再追加用户明确要求的 DeepSeek Harness 扩展，共 48 个。每个注册 ID 都有全局 Skill 安装目标；DeepSeek 通过官方共享 `~/.agents/skills` 获得同等能力。所有条目均已由 2026-11-28 官方文档或官方源码确认用户全局 AGENTS.md 默认自动加载。路径是 Adapter 的目标契约，不代表已完成真实 Host 行为验证。

| Canonical Agent ID | 官方宿主 | 默认全局 AGENTS.md 入口 | 证据 |
| --- | --- | --- | --- |
| `aider-desk` | AiderDesk | `~/.aider-desk/rules/AGENTS.md` | [官方源码，2026-11-28 固定 `417b3e5e`](https://github.com/magiksoft/aider-desk/blob/417b3e5e7fb09a8952427d142ed024a45a3aa250/src/main/task/task.ts) |
| `amp` | Amp | `~/.config/amp/AGENTS.md`；兼容 `~/.config/AGENTS.md` | [官方文档](https://ampcode.com/docs/customize/agents-md) |
| `antigravity` | Antigravity App/IDE | `~/.gemini/AGENTS.md` | [官方文档](https://antigravity.google/docs/rules/) |
| `antigravity-cli` | Antigravity CLI | `~/.gemini/AGENTS.md` 或 `~/.gemini/config/AGENTS.md` | [官方文档](https://antigravity.google/docs/rules/) |
| `autohand-code` | Autohand Code | `~/.autohand/AGENTS.md` | [官方文档](https://docs.autohand.ai/working-with-autohand-code/agents-md) |
| `augment` | Augment Code | `~/.augment/rules/AGENTS.md` | [官方文档](https://docs.augmentcode.com/cli/rules) |
| `bob` | IBM Bob | `~/.bob/AGENTS.md` | [官方文档](https://bob.ibm.com/docs/shell/configuration/configuring) |
| `openclaw` | OpenClaw | `~/.openclaw/workspace/AGENTS.md` | [官方文档](https://docs.openclaw.ai/concepts/agent-workspace) |
| `cline` | Cline | `~/.agents/AGENTS.md` | [官方文档](https://docs.cline.bot/features/cline-rules) |
| `codex` | Codex | `${CODEX_HOME:-~/.codex}/AGENTS.md` | [官方文档](https://developers.openai.com/codex/guides/agents-md/) |
| `fx` | fx | `${FX_HOME:-~/.fx}/AGENTS.md` | [官方文档](https://fx.sh/docs/configure-fx/project-instructions) |
| `kimi-code-cli` | Kimi Code CLI | `${KIMI_CODE_HOME:-~/.kimi-code}/AGENTS.md`；兼容 `~/.agents/AGENTS.md` | [官方文档](https://moonshotai.github.io/kimi-code/en/customization/agents) |
| `pi` | Pi | `${PI_CODING_AGENT_DIR:-~/.pi/agent}/AGENTS.md` | [官方文档](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/configuration.md) |
| `warp` | Warp | `~/.agents/AGENTS.md` | [官方文档](https://docs.warp.dev/agents/cli/configuration) |
| `zed` | Zed Agent | `~/.config/zed/AGENTS.md`；Windows `%APPDATA%\Zed\AGENTS.md` | [官方文档](https://zed.dev/docs/ai/instructions) |
| `codearts-agent` | CodeArts Agent | `~/.codeartsdoer/AGENTS.md` | [官方文档](https://support.huaweicloud.com/usermanual-codeartsagent/codeartsagent_ug_0019.html) |
| `codebuddy` | CodeBuddy Code | `~/.codebuddy/rules/AGENTS.md` | [官方文档](https://codebuddy.cn/docs/cli/codebuddy-dir) |
| `codestudio` | BoldCreate（原 Code Studio） | `~/.boldcreate/AGENTS.md` | [官方文档](https://docs.boldcreate.ai/cli/extensibility/project-context-and-instruction-files) |
| `command-code` | Command Code | `~/.commandcode/AGENTS.md` | [官方文档](https://commandcode.ai/docs/memory) |
| `continue` | Continue | `~/.continue/rules/AGENTS.md` | [官方源码](https://github.com/continuedev/continue/blob/main/core/config/markdown/loadMarkdownRules.ts) |
| `cortex` | Snowflake Cortex Code | `~/.snowflake/cortex/AGENTS.md` | [官方文档](https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code-desktop/instruction-files) |
| `crush` | Crush | `${XDG_CONFIG_HOME:-~/.config}/AGENTS.md` | [官方文档](https://crush.charm.land/advanced/global-context/) |
| `deepagents` | Deep Agents Code | `~/.deepagents/agent/AGENTS.md` | [官方文档](https://docs.langchain.com/oss/deepagents/code/memory-and-skills) |
| `devin` | Devin CLI | `~/.config/devin/AGENTS.md`；Windows `%APPDATA%\devin\AGENTS.md` | [官方文档](https://docs.devin.ai/cli/extensibility/rules) |
| `droid` | Factory Droid | `~/.factory/AGENTS.md`；兼容 `~/.agents/`、`~/.agent/` | [官方文档](https://docs.factory.com/harness/agents-md) |
| `forgecode` | ForgeCode | `~/forge/AGENTS.md`（不是 `~/.forge`；实现前复核路径漂移） | [官方仓库](https://github.com/tailcallhq/forgecode/blob/main/README.md) |
| `goose` | goose | `~/.config/goose/AGENTS.md` | [官方文档](https://goose-docs.ai/docs/guides/context-engineering/using-goosehints) |
| `grok` | Grok Build | `${GROK_HOME:-~/.grok}/AGENTS.md` | [官方文档](https://docs.x.ai/build/features/project-rules) |
| `jazz` | Jazz CLI | `~/.agents/AGENTS.md` | [官方文档](https://github.com/lvndry/jazz/blob/main/docs/concepts/agents.md) |
| `junie` | Junie CLI | `~/.junie/AGENTS.md` | [官方文档](https://junie.jetbrains.com/docs/guidelines-and-memory.html) |
| `kilo` | Kilo Code | `~/.config/kilo/AGENTS.md` | [官方文档](https://kilo.ai/docs/customize/custom-instructions) |
| `kimchi` | Kimchi Coding CLI | `~/.config/kimchi/harness/AGENTS.md` | [官方仓库](https://github.com/getkimchi/kimchi) |
| `kiro-cli` | Kiro CLI | `~/.kiro/steering/AGENTS.md` | [官方文档](https://kiro.dev/docs/cli/steering/) |
| `minimax-code` | MiniMax Code | `${MINIMAX_DATA_DIR:-~/.minimax}/AGENTS.md` | [官方源码](https://github.com/MiniMax-AI/minimax-code/blob/main/packages/local-runtime-v2/src/service/turn-system/persistence/global-instructions.ts) |
| `mistral-vibe` | Mistral Vibe | `${VIBE_HOME:-~/.vibe}/AGENTS.md` | [官方文档](https://docs.mistral.ai/vibe/code/cli/agents) |
| `mux` | Xum（原 Mux） | 当前 `~/.xum/AGENTS.md`；旧 Mux 为 `~/.mux/AGENTS.md` | [官方文档](https://xum.cdr.dev/agents/instruction-files) |
| `opencode` | OpenCode | `~/.config/opencode/AGENTS.md`；`OPENCODE_CONFIG_DIR` 不得迁移该 always-on 指令入口 | [官方文档](https://opencode.ai/docs/rules/) |
| `posit-assistant` | Posit Assistant | `~/.posit/assistant/AGENTS.md` | [官方文档](https://assistant.posit.co/docs/features/memory) |
| `qoder` | Qoder CLI | `~/.qoder/AGENTS.md` | [官方文档](https://docs.qoder.com/cli/memory) |
| `qoder-cn` | Qoder CLI CN | `~/.qoder-cn/AGENTS.md` | [官方文档](https://docs.qoder.cn/en/cli/memory) |
| `qwen-code` | Qwen Code | `${QWEN_HOME:-~/.qwen}/AGENTS.md` | [官方源码](https://github.com/QwenLM/qwen-code/blob/main/packages/core/src/memory/memoryDiscovery.ts) |
| `reasonix` | Reasonix | `${REASONIX_HOME:-~/.reasonix}/AGENTS.md` | [官方文档](https://github.com/esengine/DeepSeek-Reasonix/blob/main-v2/docs/SESSION_MEMORY_RETRIEVAL.md) |
| `rovodev` | Rovo Dev CLI | `~/.rovodev/AGENTS.md` | [官方文档](https://support.atlassian.com/rovo/docs/use-memory-in-rovo-dev-cli/) |
| `roo` | Roo Code | `~/.roo/rules/AGENTS.md` | [官方文档](https://docs.roocode.com/features/custom-instructions) |
| `windsurf` | Devin Desktop（原 Windsurf） | 当前 `~/.config/devin/AGENTS.md`；Windows `%APPDATA%\devin\AGENTS.md` | [官方文档](https://docs.devin.ai/cli/extensibility/rules) |
| `zcode` | ZCode | `~/.zcode/AGENTS.md` | [官方文档](https://zcode.z.ai/en/docs/agents) |
| `neovate` | Neovate Code | `~/.neovate/AGENTS.md` | [官方文档](https://neovateai.dev/docs/rules) |
| `deepseek` | DeepSeek Harness（显式共享目录扩展） | `${DSH_HOME:-~/.dsh}/AGENTS.md`，并读 `${DSH_AGENTS_HOME:-~/.agents}/AGENTS.md`；Skill 使用 `${DSH_AGENTS_HOME:-~/.agents}/skills` | [全局指令](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/context/agent-instructions/README.md)、[Skill 发现](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/skills) |

#### 4.7.2 完整排除集合（32 个）

以下 32 个 ID 与注册表内 47 个默认 ID 互斥，合计恰好覆盖 79 个 skills-cli 候选；`deepseek` 是注册表外显式默认扩展，不计入 79 项分类。排除只作用于下一期默认列表，不删除现有用户文件，也不阻止以后凭新证据重新评审。

| 主排除原因 | Canonical Agent ID | 数量 |
| --- | --- | ---: |
| 用户明确排除，保留 special 适配但不进入默认集合 | `claude-code`、`cursor` | 2 |
| 没有全局 Skill 安装目标，未通过双准入 | `eve`、`promptscript` | 2 |
| 非独立 Agent/模型宿主或通用编排、平台工具 | `universal`、`astrbot`、`inference-sh`、`loaf`、`mcpjam`、`tinycloud`、`zenflow` | 7 |
| 项目-only、手工规则清单或全局使用其它专用文件 | `replit`、`hermes-agent`、`kode`、`lingma`、`openhands`、`ona`、`tabnine-cli`、`trae`、`trae-cn`、`zencoder`、`pochi`、`adal` | 12 |
| 需要额外修改宿主设置/自定义指令目录，或当前产品已停服 | `dexto`、`gemini-cli`、`github-copilot`、`iflow-cli` | 4 |
| 产品已终止服务，不提供本期默认支持 | `firebender` | 1 |
| 官方身份或全局 AGENTS.md 证据不足，保持 unverified | `sarvam-code`、`codemaker`、`terramind`、`moxby` | 4 |

补充边界：

- DeepSeek Harness 按用户最新决定进入默认集合。DSH 官方 Skill 文档的 `user-agents` 根为 `<agentsHome>/skills`，与全局指令证据共同满足双准入；`deepseek → skillsAgentId: pi` 只是显式安装调用映射，不宣称 skills-cli 已提供 DeepSeek ID。DSH 处于 developer preview，默认声明必须绑定已核验版本/revision，版本漂移需重新验证。
- Oh My Pi、Work Buddy 不在 `skills@1.7.6` 的 79 个 canonical ID 中，且未获得本次显式扩展决定，因此仍不进入默认集合；以后只能通过同类的独立公开契约与显式评审加入。
- `antigravity`、`antigravity-cli` 等共享指令目标的条目仍分别保留 skills-cli ID，但 instruction transaction 按目标去重。`windsurf`、`devin` 同理共享当前 Devin 指令路径。
- `codestudio`、`mux`、`windsurf` 等更名产品继续采用 skills-cli 原 ID；实现时必须锁定已核验的当前/legacy Skill 兼容路径，路径漂移或兼容证据失效时先移出默认集合，不静默猜测。
- 默认列表表示安装器与公开契约支持，不表示 48 个宿主都已通过真实运行评测。每个宿主仍分别记录 installed、healthy、host-configured 和 host-verified。

## 5. 实施顺序

本迭代只发布一个新的 major 版本，不为中间状态提供公开兼容承诺。

| 阶段 | 交付内容 | 进入下一阶段条件 |
| --- | --- | --- |
| WP0 基线 | Codex 续接、Guidance、79 个候选 + DeepSeek 扩展的 Host Registry 和当前失败台账 | 价值 corpus/evaluator 与 Host 双准入证据冻结，正确性 suite 独立演进 |
| WP1 新契约骨架 | 新 schema、SQLite/portable record、统一 unsupported-schema、旧格式拒绝测试 | 新对象可创建，旧对象全部 fail-closed |
| WP2 Memory storage/Scope/capture | SQLite/Markdown、画像/shared、有效候选、relevance、自动 proposal、capture status | 写入恢复、scope、spoof、候选覆盖与统计负向测试通过 |
| WP3 Guidance | brief SQL 投影、读取预算、route held-out | 输出/计算预算通过，不再扫描 frontmatter |
| WP4 Source Anchor | 三类 digest、漂移复核、同步后 unverified | 全部 source 漂移场景通过 |
| WP5 Task v4 | verifier 预绑定、blockedBy/ready、当前验收 | verifier drift、cycle、旧证据失效通过 |
| WP6 Handoff/Host | offer/accept/ack、signal receipt、条件性 Codex hook | 人工恢复与真实 Codex 场景通过 |
| WP7 Git sync/Backup/forget | portable metadata + body、三方冲突、global profile opt-in、tombstone、forget plan/apply | 双设备、派生删除、冲突和 restore 场景通过 |
| WP8 最终验收 | 全部门禁、真实 Codex、文档、包和发布复核 | 发布候选满足第 7 节全部条件 |

### 5.1 Owner 文件映射

| 工作包 | 主要 owner 文件 |
| --- | --- |
| WP0 | `packages/evaluation/catalog/behavior/scenarios.v1.json`、`catalog/routing/prompt-route-corpus.v1.json`、`catalog/hosts/host-capability-matrix.v1.json`、`packages/evaluation/src/benchmarks/prompt-route/`、`packages/cli/src/adapters/`、`packages/cli/src/installation/skills.ts`、`packages/cli/src/adapters/__tests__/{adapter-registry,adapter-conformance}.test.ts`、`packages/cli/src/installation/__tests__/skills-installation.test.ts`、`scripts/preflight/preflight-tool-catalog.ts`、`template/skills/krx-harness/assets/data/tool-catalog.yaml` |
| WP1 | `packages/cli/src/shared/types.ts`、`packages/cli/src/installation/{install/install-commit,records/record-validation,records/records}.ts`、`template/skills/krx-harness/manifest.json`、`template/skills/krx-harness/assets/schemas/{task,memory-record,project-backup-manifest}.schema.json`、`packages/krx/src/lib/task/task-record.ts`、`lib/memory/{storage,core}/`、`lib/backup/{bundle/backup-contract,sync/sync-contract}.ts`、`lib/search/index/search-index-contract.ts` |
| WP2 | 新建 `packages/krx/src/lib/memory/storage/`、`lib/memory/profile/`、`lib/memory/shared/`，以及现有 `commands/memory/`、`lib/memory/input/{memory-candidate-discovery,memory-capture-eligibility}.ts`、`lib/bootstrap/bootstrap-recommendations.ts`、`lib/search/index/search-index-contract.ts` |
| WP3 | `packages/krx/src/commands/bootstrap/bootstrap.ts`、`lib/bootstrap/{bootstrap-memory,bootstrap-recommendations}.ts`、`lib/memory/storage/`、`lib/workspace/project-snapshot.ts`、`lib/task/task-model.ts`、`packages/evaluation/catalog/routing/prompt-route-corpus.v1.json` |
| WP4 | 新建 `packages/krx/src/lib/memory/verification/`、`lib/workspace/`、`lib/filesystem/`、`lib/memory/maintenance/`、`lib/memory/storage/`、`lib/bootstrap/bootstrap-memory.ts`、`lib/backup/sync/sync-allowlist.ts` |
| WP5 | `template/skills/krx-harness/assets/schemas/task.schema.json`、`packages/krx/src/types.ts`、`lib/task/{task-record,task-model,task-store,task-evidence,task-verification}.ts`、`commands/task/`、`lib/workflow/workflow-relations.ts` |
| WP6 | `packages/krx/src/lib/memory/handoff/`、`lib/memory/core/{memory-handoff-identity,rules/memory-handoff-generation-rules}.ts`、`program/memory/memory-autopilot.ts`、`packages/cli/src/adapters/`、`packages/evaluation/src/adapters/codex/` |
| WP7 | `packages/krx/src/lib/backup/{bundle,git,restore,sync}/`、`template/skills/krx-harness/assets/schemas/{memory-record,project-backup-manifest}.schema.json`、`packages/krx/src/lib/memory/{storage,profile,shared}/` |
| WP8 | `packages/evaluation/`、`scripts/preflight/`、`apps/docs/site/capability-evidence.yaml`、`apps/docs/site/{zh,en}/`、`template/skills/krx-harness/docs/`、`README.md`、`llms.txt`、`AGENTS.md` |

`packages/krx/src/lib/...` 均位于 `packages/krx/src/` 下；`lib/...` 的写法在同行表中沿用该前缀。新增文件必须归属现有 owner，不在仓库根目录新建第二套 Runtime 或测试树。

## 6. TODO List

### WP0：基线与范围冻结

- [x] **T00-01** 固定候选 commit、工作树 digest、Node/Codex 版本和 package 构建产物；确认现有工作树修改全部纳入或排除，不把未审变更混入候选。执行证据（2026-11-29）：候选绑定基准 `develop@a5e3403c584748bdeb784ae254545228fde8b02b` 与完整工作树内容 digest（未创建新 commit）；Node v22.23.2、pnpm 10.13.0、npm 10.9.8，Codex 为 not-installed。实际候选为 `/Volumes/WorkDrive/dev-env/.tmp/kyrbis-final-20261129/kyrbis-0.9.0.tgz`，SHA-256 `98fa8b69800e1e979b64272427a4adfb4e859ebee4d464a535281e4ff32f47c7`，401 文件；全部状态条目与未跟踪文件纳入工作树digest，npm files allowlist决定发布内容，临时目录不进入包。机器可读冻结记录位于同目录 `candidate.json`。
- [ ] **T00-02** 复用现有 Codex 压缩后续接场景，冻结独立的价值/held-out corpus 与 evaluator，建立无 Memory、简单全文、当前 Harness 三组初始记录；结果绑定 candidate/Host/模型/scenario/evaluator digest，正确性 suite 不使用这份价值契约。执行进展（2026-11-29）：已定义 20-cell `value-corpus.v1.json`、严格 schema、独立 evaluator 与分离测试，并新增四臂运行器、candidate/Host/model/scenario/evaluator digest 绑定；契约仍为 `proposed`，且本机 Codex transport 不可用，正式冻结与三组真实基线仍待执行，不能把运行器完成当作本项完成。
- [x] **T00-03** 记录 clean/dirty、多 Task、1k/10k Memory 下的 brief 字节、读取量、时延和启动调用，运行现有 deterministic route corpus。执行证据（2026-11-29）：`evals/brief-startup-baseline.v1.json` 绑定 HEAD、Node 和 bundle digest，含 clean/dirty 1k/10k 四格与完整 filesystem 调用；1k/10k 文件打开为 3095/30095 次，定向基线测试 3/3 通过。独立 multi-task 格含 2 个 active Task、50 次文件打开；route corpus 的现有场景纳入 WP3 对照，不把耗时作为独立机械门禁。
- [x] **T00-04** 对比 AGENTS.md、rulesync/ruler、skills、dotagents 与 Host 原生 rules/memory/hooks，确认本迭代只保留跨 Host 迁移、事务、工作状态和验收增量。执行证据（2026-11-29 官方文档/源码复核）：复用 skills-cli 与宿主原生 rules/memory/hooks，不另建格式转换、MCP/权限或 Registry；保留 proposal/checksum 所有权、staging/锁/恢复、记录式退出、跨 Host Task/Handoff 和当前机械验收。来源包括 agents.md、rulesync、ruler、vercel-labs/skills、getsentry/dotagents、Codex/Claude/Cursor/OpenCode 官方文档；结论不冒充真实 Host 证据。
- [x] **T00-05** 核实 Codex 官方 PreCompact/SessionEnd 和自动化能力，形成 go/no-go；未核实成功时 hook 标记为不做自动接入，而不是无限阻塞。执行证据（2026-11-29）：Codex 官方 Hooks 文档与 `openai/codex` 源码均确认 PreCompact/SessionEnd，结论为 go；信任审核、短超时和线程结束语义纳入 T06-05。
- [x] **T00-06** 决策变更（用户最新要求）：原“tool-catalog 仅 guidance、不写 Runtime inventory”作废，另立 `Tool Inventory schema 1`，实现版本化的 `tools list/select/check/refresh/record` 与本机 `state/tools/inventory.yaml`。catalog 仅作后端索引，Agent 只读取按 capability 裁剪的结果；inventory 仅保存本机已探测证据与动态增减记录，不进入 Memory、backup、sync 或远端。`check` 只读，`refresh` 默认 proposal，只有显式 `--apply` 才在 identity、锁和原子写保护下更新。执行证据（2026-11-29）：现有 tools 全命令/schema/事务已核实，新增 `tools-portability-negative.test.ts` 验证 inventory 不进入 Backup/Sync，定向测试 1/1 通过。
- [x] **T00-07** 冻结有效捕获基线：画像维度覆盖、profile/global/project 各 kind 的有效条目、候选发现/接受/跳过原因、Core 可达率、metadata/body 字节比、1k/10k 记录启动成本；保留当前真实计数作为基线，不设低质量文件数量目标。执行证据（2026-11-29）：第 2.1 节冻结画像、全局/项目覆盖、维护积压、候选探针和 47/165 的 metadata 大于正文分布；165 份文档的 metadata/body 为 143,120/453,814 bytes；历史捕获率为 not-measured，1k/10k 成本由 T00-03 基线绑定。
- [x] **T00-08** 对 Node 22.20/24 的 SQLite 驱动做确定性 spike，验证事务、WAL、foreign key、锁、故障注入、可移植导出和 npm 打包；冻结唯一驱动与同步 API。若内置能力不足，先评审成熟预构建库的安装/发布成本，不实现动态 fallback。执行证据（2026-11-29）：Node 22.20/24 官方 API 文档确认 DatabaseSync 与 sqlite.backup；当前 Node 22.23.2 实测事务、WAL、foreign key、user_version、backup、integrity 全通过，冻结 `node:sqlite` 为唯一驱动。
- [x] **T00-09** 冻结 `skills@1.7.6` 全量 79 个 Agent ID 的 Host Registry 审计，并追加 DeepSeek 显式扩展：逐一记录产品身份、全局 Skill 路径、全局 AGENTS.md 路径、官方证据 URL/日期和 eligible/reasonCode；79 个候选必须恰好分类一次，默认集合由 47 个双准入注册项 + DeepSeek 组成。执行证据（2026-11-29）：新增 `evals/host-registry-classification.{v1.json,schema.json}` 与定向测试，覆盖 digest、79 分类、47+32、DeepSeek、顺序及篡改负例，复核运行 10/10 通过。

### WP1：新契约骨架

- [x] **T01-01** 定义 Task v4、Memory SQLite/Markdown/portable record schema 2（取消二级版本字段）、Current profile schema 2、Source verification 1、Handoff accept 1、Backup/Sync 2（含逐记录 metadata + body、`control/deletions.json`、Task transfer schema 2 与 allowlist）和统一错误响应。执行证据（2026-11-29）：Task4、Memory2、Profile2、Source verification1、Handoff offer/accept1、Backup/Sync2和install4均有实际schema与实现；各域定向测试通过。
- [x] **T01-02** 将 install record 升级为 schema 4；旧记录只报 `unsupported-schema`，不执行 install/restore/uninstall。执行证据（2026-11-29）：InstallRecord、commit、manifest、health/validate 同步为 4，旧版本恢复负向测试保留；定向 5 文件 179 测试通过，重建后打包生命周期与 Runtime bin 8/8 通过。
- [x] **T01-03** 在 Memory root、Task store、Backup inspect、Sync base 入口统一执行版本白名单，任何不支持版本都 fail-closed。执行证据（2026-11-29）：新增 `packages/shared/src/errors/unsupported-schema.ts`，CLI install与krx Memory/Task/Backup/Sync/Handoff/profile共用五字段契约；共享原语3项测试通过。
- [x] **T01-04** 删除剩余 migration/legacy reader/dual-write/dual-read/deprecated alias 和过渡命令；保留的代码只负责拒绝。执行证据（2026-11-29）：旧Markdown公共命令已删除或由schema2 capture/lifecycle/maintenance/curation/promotion取代；跨区环解耦，hooks边显式登记，结构负向测试21项通过；复核Harness 126文件788通过、2 skipped，typecheck全过，preflight cli 686 checks通过。
- [x] **T01-05** 为每种旧格式添加负向测试，断言零写入、零转换、零自动删除、稳定错误码和明确 nextAction。执行证据（2026-11-29）：新增 `unsupported-schema-matrix.test.ts` 覆盖install/Memory/Task/Backup/Sync/Handoff/profile，7项测试验证五字段与旧字节不变、零新增文件。
- [x] **T01-06** 定义稳定 memoryId、profile dimension registry、canonical metadata JSON、排除自身及本机字段的 contentDigest、semanticDigest、parentContentDigest、SQLite `user_version` 与 recovery operation schema；禁止 rowid/path 成为跨设备身份，并冻结 Memory/profile 共用 digest golden vectors。执行证据（2026-11-29）：`memory-identity.ts`、canonical JSON、content/semantic/parent digest、profile registry、SQLite user_version 与 storage operation schema 已实现；`memory-digest-golden-v1.json` 和身份/恢复测试通过。

### WP2：SQLite/Markdown Memory、画像、Scope 与有效捕获

- [x] **T02-01** 用统一 `schemaVersion` 和 namespace/disclosure/relevance 替换旧 scope 及全部二级版本字段，旧字段不读取；结构化 metadata 只写 SQLite，Markdown 只保留 memoryId/schemaVersion 与正文。
- [x] **T02-02** 将 disclosure 应用于 ranking 前 SQL 查询，将 relevance 应用于自动注入前过滤，并同步 cache/index key；shared 只能由合法 global shared writer 产生。
- [x] **T02-03** 添加跨 project、global/project/shared、显式空授权及同项目 path/workstream/session 的正反例矩阵。
- [x] **T02-04** 将 eligibility 接入固定自动 sidecar 路径；无法归因的调用统一按自动/未验证处理。
- [x] **T02-05** 添加 origin/authorized/source 自报欺骗测试，证明其不能扩权、不能形成 verified durable、不能 promotion。
- [x] **T02-06** 实现每 root 一份 SQLite 的受管初始化、唯一驱动、PRAGMA、外键、Memory root 锁和有界事务；旧目录、DB 版本不匹配和不受管布局全部 fail-closed。
- [x] **T02-07** 实现统一 `writeValidated`、staging/pre-image、`prepared/body-replaced/metadata-committed/committed` 和显式 recover；对 rename、body-replaced、metadata commit、check、committed、清理前后逐点 fault-injection，验证提交前回滚、提交后 roll-forward、committed-but-check-failed/cleanup-required，证明无 active orphan、无静默丢正文、无重复 mutation。
- [x] **T02-08** 扩展 `memory check`，覆盖 SQLite integrity/foreign key、DB/Markdown memoryId 与 contentDigest、missing/orphan content、非法链接、core 可达和 recovery-required；只读检查不得自动修复。
- [x] **T02-09** 将当前画像完整纳入新 `profile_entries` 契约，使用 UNIQUE(key)、32 条容量、explicit/high 窄通道和原位 reconcile；bootstrap 只读 DB，pause/forget/conflict 生效，不读取或生成可写 profile.md。
- [x] **T02-10** 实现稳定维度注册表与扩展候选发现，覆盖通信、工程、兴趣、个人、项目 input、finding/experience；用 HTTP 库、跨任务中文、本仓测试约束和单次中文等固定样例验证路由，禁止项目事实进入画像。
- [x] **T02-11** 实现独立设备级有界诊断事件流、可重建 capture_events 投影与只读 `memory status --json`，按 discovered/proposed/written/skipped/failed、reasonCode、kind/status/verification、profile 维度和 Core 可达率统计；默认无 Prompt 正文，事件不同步且有保留上限，返回 captureWindow.since/truncated。用 uninitialized/layout-occupied/DB-corrupt/recovery-pending 证明失败仍可查询，诊断存储不可写时返回 capture-diagnostics-unavailable。
- [x] **T02-12** 实现独立 global shared finding/experience 与派生 Global Core 路由，保留 sourceProject/sourceRefs/relevance；已有旧 lesson 不自动导入，画像不得成为共享经验容器。执行证据（2026-11-29）：SQLite布局、统一schema/digest、四阶段恢复、memory check、scope矩阵、capture路径、画像/shared和事件/status均已实现；新增11个Memory测试文件76例，全量Harness复核156文件1051通过、2 skipped，typecheck通过。后续终审已补齐通用Search的SQLite/disclosure隔离与中央binding负向矩阵。
- [x] **T02-13** 建立有效捕获 Eval：比较扩展前后候选召回、误捕获率、no-write 原因和真实写入可达率；数量改善后仍须通过证据、去重和 curation 门禁，不以文件总数判定成功。执行证据（2026-11-29）：新增 capture probes/runner/verifier 与 `capture-effectiveness.v1.json`，67条真实命令绑定输出digest；候选召回2/7→7/7、误捕获0/6、写入后check/Core可达5/5，Host行为not-measured；新增16项测试复核通过。

### WP3：Guidance

- [x] **T03-01** 用 `projectSummary` 替代完整 status 列表，用 `taskSummaries` 替代完整 acceptance/evidence/checkpoints。
- [x] **T03-02** 为 brief 增加 32 KiB/400 行硬预算和稳定字段降级顺序；full 诊断入口独立处理。
- [x] **T03-03** 让 brief 通过有界 SQL + 派生 Core 替代 frontmatter 扫描，跳过未输出的完整 maintenance，并实现 Memory row/body、Task/status/workspace digest 的确定性条目与字节预算；超限返回 `budget-exhausted/inconclusive`，workspace digest 只按实际需要共享计算一次。
- [x] **T03-04** 增加 clean/dirty、多 Task、多 Memory 的输出/读取测试，分别验证条目/字节预算和时延基线，防止只靠输出截断或机器耗时冒充计算预算。
- [x] **T03-05** 将长元评审、嵌套引用、多动作和中英混合请求加入 held-out corpus，分别报告原 corpus 与新增结果。执行证据（2026-11-29）：brief v3 投影、32KiB/400行与独立full预算、有界Task/Workspace/SQL读取、10例held-out及分离报告均已实现；复核5个关键测试文件35 passed、1 skipped。

### WP4：Source Anchor

- [x] **T04-01** 在 WP1 已冻结的 contentDigest golden vectors 之上实现 source-refs/anchors 对应关系和外部 observedDigest；本工作包不再重新定义 canonical contentDigest。
- [x] **T04-02** 在 maintenance 中实现 source-changed、content-changed、source-refs-changed、source-missing 和 corroborate 独立来源语义。
- [x] **T04-03** 确保换 workspace 默认 unverified、verification 不同步、人工纠正可在索引重建后保留；增加“同 projectId、不同 workspaceId、相同正文与来源 digest”的负向测试。
- [x] **T04-04** 添加不可读、越界、生成文件、debounce 和预算耗尽测试，禁止自动判错或删除。执行证据（2026-11-29）：Source verification、anchors、maintenance漂移、workspace失效与Search三模式/隔离键均已实现；新增4文件33测试复核通过，全量Harness 164文件1111通过、2 skipped。CLI/Sync接线仍在后续集成完成。

### WP5：Task v4

- [x] **T05-01** 实现 acceptance verifier 预绑定和实际执行一致性校验。
- [x] **T05-02** 让 criterion/verifier/scope 变化使旧证据失效；未预绑定或漂移命令不得通过，并用 Agent 自创命令的 proposal 测试证明预绑定不被误述为语义验收。
- [x] **T05-03** 实现 blockedBy、缺失/自依赖/环检测和 ready 派生查询，不自动启动任务。
- [x] **T05-04** 保持 complete 只经 acceptance gate，拒绝 v3 及更早 Task 和旧证据，不做迁移。执行证据（2026-11-29）：Task v4、预绑定/失效、blockedBy/ready、move/transfer/restore已实现；新增verifier/dependency/transfer测试，复核关键5文件46/46通过。

### WP6：Handoff 与 Host signal

- [x] **T06-01** 实现非消耗 offer、原子 accept、稳定 claimId、同 owner 幂等重取和 ack。
- [x] **T06-02** 实现 accept/ack/release 的同事务 owner 检查，以及 accept 后、ack 前崩溃的同 owner 恢复和人工 release/reset。
- [x] **T06-03** 添加 two-racers、response-lost、manual-recovery 测试；不实现自动 lease/fencing。
- [x] **T06-04** 实现最小 signal receipt、replay、cursor 推进和存储不可写结果，确保模型失败不会撤销已保存记录。执行证据（2026-11-29）：offer/accept/ack/release、SQLite同事务Core、host signal/replay、Codex受管hook已实现；复核6个新测试文件34/34通过。T06-05真实Codex未运行，保持未完成。
- [ ] **T06-05** 仅在 T00-05 为 go 时实现 Codex hook 的 dry-run/install/restore/uninstall 和真实场景；为 no-go 时只发布 guided 状态。执行进展（2026-11-29）：受管 hook 生命周期、signal/replay 与负向测试已实现；最终候选已绑定并通过包内容检查，但本机 `codex` 不存在且凭据/CODEX_HOME 均未配置，真实 PreCompact/SessionEnd 场景无法执行。本项 blocked；nextAction 是在安装 Codex 并配置合法凭据的环境运行 T08-03。

### WP7：Git 同步、Backup 与 forget

- [x] **T07-01** 实现 Backup/Sync schema 2 和旧版本拒绝；逐记录 canonical metadata JSON + Markdown、`deletion-controls` 分别进入 manifest、contentDigest/sourceDigest、sync-base allowlist 和冲突矩阵，缺失任一对应资源即 inspect 失败。
- [x] **T07-02** 实现 forget plan，覆盖 SQLite 行、画像 key、正文、引用、索引/cache/staging/recovery、旧 bundle、restore 和 sync base。
- [x] **T07-03** 实现显式 forget apply 和派生世界清理；DB/正文经 writeValidated，dry-run 与 apply 分开验收。
- [x] **T07-04** 实现非正文 tombstone 与独立、proposal 绑定、幂等的 deletion-control ingestion；验证 records 冲突时可明确返回 controls-applied/records-blocked 且不推进 rejected base，重放和后续 create 仍受防复活约束。
- [x] **T07-05** 验证 active Task/accept/evidence 不跨设备自动合并；transfer schema 2 完整保留 verifier，重置 pending/evidence 并绑定新 projectId/workspaceId/baseline，必须重新执行验收。
- [x] **T07-06** 保持 Memory 锁内 portable export、锁外 inspect/Git 操作和 `devices/<deviceId>/main` 普通 push；断言 bundle 永不含 SQLite/WAL/SHM/dump、rowid、本机索引、capture events 或 verification。只有 push 成功并确认 remoteCommit/bundleDigest 才推进 published base，失败、non-fast-forward 和响应丢失不推进。
- [x] **T07-07** 实现按 memoryId/profile key + contentDigest 的 base/local/remote 三方冲突矩阵和 parentContentDigest 可信 base 选择，覆盖 metadata-only、body-only、both-changed、local-deleted、remote-deleted、identity/path collision、base-unavailable、genesis remote 重放 + local 已修改和 A→B→A；禁止 updatedAt last-write-wins、semanticDigest 版本比较和字段级静默合并。
- [x] **T07-08** 实现显式 initial-adoption：空设备/空身份、无 base、无 deletion control 时，经 inspected 当前 bundle + 独立 proposal 接收非 genesis 当前版本，提交后 finalise 当前 remote 为 applied base；验证不伪造祖先已验证、既有 base/local deleted 或 tombstone 不能走 adoption。
- [x] **T07-09** 实现 apply 的 proposal 绑定、writeValidated 和 `records-committed → base-committed` finalization，随后重建 Core、失效全文索引并置 unverified；对 base 推进前崩溃重放只校验并 finalise、不重复写正文，故障注入证明不会产生半条 portable record、active orphan 或提前 base。
- [x] **T07-10** 实现独立 global bundle 的显式 profile/shared 导出与同步；画像按 key 定位并以 contentDigest 比较冲突、shared 按 memoryId 定位并以 contentDigest 比较冲突，semanticDigest 仅查重，项目 backup 默认不包含全局数据，敏感内容和删除仍需独立授权。
- [x] **T07-11** 用独立设备根目录执行端到端 Git 测试：新增、修改、空设备首次接收 v2、genesis 重放 + local 已修改、A→B→A、离线分叉、push 失败/响应丢失、apply/base 推进前崩溃、重放、non-fast-forward、forget/tombstone、DB 重建和 workspace 换绑；比较最终 canonical records/base 而非 SQLite 文件字节。执行证据（2026-11-29）：Backup/Sync/restore/forget schema2、deletion controls、双设备、Git确认、global bundle与finalization均已实现；复核7个关键测试文件42/42通过，Backup定向122项通过。

### WP8：最终验收与发布

- [x] **T08-01** 将本方案全部新场景加入独立的 deterministic/property/fault-injection 正确性 suite；不得修改 WP0 已冻结的价值 corpus、cell 集合或 evaluator digest。执行证据（2026-11-29）：全部新场景进入 deterministic/property/fault-injection 套件；最终 coverage 单元 317 文件 2066 通过、4 skipped，scripts/eval 71 文件 485 通过、2 skipped，静态 preflight 1311 checks；价值 corpus 保持独立的 proposed 契约，未被正确性 suite 消费。
- [x] **T08-02** 运行 `pnpm run test:harness`、`pnpm run preflight`、`pnpm run test:coverage`、`npm pack --dry-run`，保留精确输出。执行证据（2026-11-29）：Harness 151 文件 955 通过、2 skipped；prepack 内完整 preflight 1311 checks、317 文件 2067 通过、3 skipped；最终 coverage 单元 317 文件 2066 通过、4 skipped，全局 lines/statements/functions/branches 为 91.13/89.24/95.84/82.63，scripts/eval 71 文件 485 通过、2 skipped，覆盖率 94.96/94.96/98.15/78.89；`npm pack --dry-run` 成功，401 文件、约 1.8 MB。构建与测试使用跨进程 dist 锁，完整单元另连续两次通过。
- [ ] **T08-03** 使用同一绝对 candidate、SHA-256、model 和全新 output dir 执行真实 Codex 与发布门禁，覆盖续接、compaction/replay、Memory、Task、Handoff 和禁止行为：

  ```bash
  pnpm run eval:codex \
    --package-artifact /absolute/path/kyrbis-candidate.tgz \
    --expected-package-sha256 <candidate-sha256> \
    --model <model-id> \
    --output-dir /absolute/path/fresh-eval-runs

  pnpm run eval:gate \
    --runs-dir /absolute/path/fresh-eval-runs \
    --package-artifact /absolute/path/kyrbis-candidate.tgz
  ```

  保存候选绑定 artifact、独立 evaluator 结论并经 maintainer review；不得让 gate 读取默认目录中的历史 suite。

  执行进展（2026-11-29）：最终候选 SHA-256 为 `98fa8b69800e1e979b64272427a4adfb4e859ebee4d464a535281e4ff32f47c7`，模型参数为 `gpt-5.1-codex`，全新输出目录为 `/Volumes/WorkDrive/dev-env/.tmp/kyrbis-final-20261129/codex-runs-bound`。命令在包内容一致性检查后返回 `Codex CLI is unavailable`，未执行真实模型，也未运行 eval gate；本项 blocked，不得据此声称 Host 验证通过。
- [ ] **T08-04** 在同一 WP0 冻结价值契约下重跑无 Memory、简单全文、当前 Harness 和最终候选四个实验臂，报告成功率、成本、负迁移和 inconclusive；若 evaluator 或 cell 集合必须变化，则四个实验臂全部用新契约重跑，不混用旧 digest 记录，也不把基础设施失败算产品通过。执行进展（2026-11-29）：四臂运行器、隔离/预算/held-out/outcome/digest和CLI已实现，复核8文件62测试通过；价值契约仍为 `proposed`；最终候选绑定的四臂报告位于 `/Volumes/WorkDrive/dev-env/.tmp/kyrbis-final-20261129/value-runs-bound/value-report.json`，80 个 cell 全部 not-measured/transport-unavailable，结果 inconclusive，成功率和成本均不可计量，故本项保持未完成。
- [x] **T08-05** 更新 architecture、SQLite/Markdown 布局、Memory/profile/shared reference、portable bundle/Git sync、Task reference、ADR、CLI help、capability evidence、Host matrix、AGENTS.md 和发布说明，清除迁移/legacy、profile.md/core.md 当前读取和直接同步 DB 的承诺。执行证据（2026-11-29）：README/llms/AGENTS、双语docs、模板owner、能力矩阵和Eval README均已同步；docs build与无死链检查、markdownlint、文档相关断言及完整preflight通过。
- [x] **T08-06** 执行最终反向审查：检查是否仍存在旧格式 reader、隐式转换、双写、fallback、未测旧路径和文档漂移。执行证据（2026-11-29）：四轮独立只读审查覆盖旧格式、中央binding、Search正文一致性、Backup pair、Task预算、Route fail-closed与文档漂移；发现的阻断均已修复并补回归，最终复核PASS、无P0/P1或实际P2，相关定向19/19通过。
- [ ] **T08-07** 只有全部 TODO 完成或明确属于非目标后才允许发布；任何 P0/P1 缺陷、真实 Codex 未验证或旧格式可写路径均阻止发布。执行结论（2026-11-29）：正确性、覆盖率、文档、包清单和最终反向审查均通过，但 T00-02、T06-05、T08-03、T08-04 因价值契约未正式冻结及真实 Codex 不可用而 blocked；因此发布判定为 blocked，本项不完成，未执行 publish 或远端写。
- [x] **T08-08** 为 Host Registry 增加契约测试：默认 ID 与 skills-cli 精确相等（仅 `deepseek` 使用显式 `skillsAgentId: pi`）、无隐藏 alias/映射、79 个候选分类完备、`--agent all` 包含 `deepseek` 但不选其它 special/排除项；每个默认 Adapter 运行全局路径、SafePath、Markdown 渲染、skills add/remove dry-run 和安装生命周期 conformance，并覆盖共享 instruction/Skill target 的写入去重、peer 保留、最后一个 peer 卸载及 dotagents 共存/互 prune 负例；OpenCode 负向测试必须证明 `OPENCODE_CONFIG_DIR` 不错误迁移 AGENTS.md，XDG 支持只有在官方源码冻结后才可加入；真实未运行宿主保持 not-measured。执行证据（2026-11-29）：48默认Adapter、DeepSeek显式映射、共享peer和64项有界诊断已实现；复核Host关键6文件93测试及diagnostics 11/11通过，79分类契约10/10通过。

## 7. 最终验收矩阵

| 类别 | 必须通过的验收 |
| --- | --- |
| 破坏性契约 | 所有旧 schema 均 fail-closed，零迁移、零转换、零自动删除；不存在兼容分支 |
| SQLite/Markdown | 每 root 独立 DB、schema/integrity/foreign key 有效；memory_documents 行与正文一一对应；rename/body-replaced/metadata-commit/check/cleanup 各故障点按回滚分界恢复，无 active orphan、提交后反向回滚、双写双读或静默修复 |
| 有效捕获与画像 | 通用技术/语言/项目约束/finding/experience 候选覆盖提高，单次与项目事实不误写画像；DB 不可用时 skip/failure 仍可经设备事件流查询；画像 UNIQUE(key)、容量与 explicit/high 门禁通过 |
| Scope/shared | 跨 project、global/project/shared、显式拒绝、同项目 relevance 和缓存降级负向测试通过；Global Core 能路由合法 shared finding，旧 lesson 不自动导入 |
| Source Anchor | 正文、canonical metadata、source-refs、外部来源或 workspaceId 漂移均失效；同 projectId/相同内容跨 workspace 也不继承 fresh |
| Capture 权限 | 自报字段不能扩权；自动路径只产生 proposal/unverified，画像仅保留 explicit/high 窄通道 |
| Task | verifier drift、未预绑定命令、依赖环、缺失依赖、旧证据和旧 schema 全部拒绝；Agent 自创命令不能冒充已确认语义；transfer 保留 verifier 但清空旧证据 |
| Handoff | offer 不消费、竞争只有一个 accepted、响应丢失可重取、人工 release 可恢复 |
| Signal | 同 signal 重放无二次 mutation，存储不可写不伪报 checkpoint 成功 |
| Git sync | bundle 仅含 canonical metadata JSON + Markdown + 控制资源；空设备可经显式 initial-adoption 接收 v2，genesis 重放不误报，双设备新增/修改/A→B→A/分叉按可信 parent + contentDigest 三方处理，无 LWW；push/apply finalization 前 base 不提前推进，崩溃重放不重复写；apply 后 Core/索引重建且 unverified，SQLite/WAL/SHM 从未进入 Git |
| Backup/forget | SQLite 行与正文同步删除，派生世界无目标正文或可恢复内容；仅保留经授权的 tombstone 元数据并披露字典攻击与不可清除副本限制；有 tombstone 不复活 |
| Guidance | brief 不超过版本化输出/计算预算，route 原 corpus 与 held-out 分别达标 |
| 真实 Host | 最终候选的 Codex 场景全部通过，artifact、模型、版本和 evaluator 可复核；其它默认 Host 没有真实运行时不得写成 host-verified |
| Host Registry | 79 个 skills-cli 候选分类完备，另有 DeepSeek 官方共享目录证据；默认 ID 与 skills-cli 一致（DeepSeek 仅显式安装映射），`--agent all` 含 `deepseek`，但不含 Claude Code、Cursor、项目-only、配置-only、无全局 Skill 或 unverified 项 |
| 文档与包 | 文档无当前迁移承诺，capability evidence 与实现一致，pack 内容正确 |

最终发布还必须同时满足：

- `pnpm run preflight` 和 `pnpm run test:coverage` 通过；
- 真实 Codex suite 通过，且没有以 infra/evaluator inconclusive 替代行为通过；
- 价值/成本门禁没有回归，安全负向测试没有例外；
- 没有遗留 P0/P1 缺陷、未审兼容分支、未验证支持声明或过期文档。

## 8. 非目标与停止条件

| 项目 | 本迭代决定 |
| --- | --- |
| 历史版本 | 直接拒绝，不写迁移或兼容代码 |
| 自动 Handoff 接管 | 不做；仅 offer/accept/ack 和人工 release |
| 向量/图/FTS5 检索 | 不做；保留 SQL metadata 过滤 + MiniSearch/scan |
| SQLite 直接 Git 同步/实时复制 | 不做；只同步 portable metadata JSON + Markdown，raw DB 不进入 Git |
| 捕获事件后台队列 | 不做；capture_events 只是有界本机审计，保留同步 maintenance/curation |
| daemon/Dreamer/通用队列 | 不做；保留同步 maintenance/curation |
| 第二个 Host transport | 不做；只闭合 Codex 真实证据；扩大默认 Adapter 集合不等于新增 transport 或真实 Host 通过 |
| 非默认 Host | 不进入 `--agent all`；Claude Code、Cursor 是显式排除项，其它 special/unsupported 项必须记录具体原因，不把显式排除误写成宿主能力不存在 |
| 新 Backup Provider | 不做；保持 Git-only |
| 多 Agent 调度 | 不做；ready 只是查询 |
| 自动规则提升 | 不做；promotion 只生成 proposal |
| Codex hook 官方能力未证实 | 不安装、不冒充；公开状态保持 guided |

如果核心范围中的 SQLite/Markdown 一致性、有效捕获覆盖、画像/shared 分层、Host Registry 双准入、Scope、Source Anchor、Task v4、Handoff 最小恢复、Git 三方同步、Backup 防复活或真实 Codex 证据未闭合，本迭代不得称为完成，也不能用新增研究项替代这些未完成项。

## 9. 完成定义

只有同时满足以下条件，当前版本最终优化迭代才结束：

1. 第 6 节 TODO 全部完成，或经明确记录属于第 8 节非目标；
2. 新契约成为唯一可读写格式，旧格式只有拒绝路径；
3. 所有安全负向测试、确定性门禁、覆盖率和包检查通过；
4. 真实 Codex 候选证据完整并经 maintainer review；
5. 公开文档、schema、实现、测试、能力矩阵和发布说明一致；
6. 没有为后续版本留下任何“临时兼容”“后续迁移”“暂存双写”或“以后删除”的过渡代码。

最终目标不是堆叠更多 Memory 文件，而是让当前版本在唯一、清晰、可验证的新契约下完成闭环：**该记的有效内容能发现、能写入、能索引，跨机器能同步，来源能核准，任务能接上，危险操作能停住，目标数据能删掉，并能用证据证明。**
