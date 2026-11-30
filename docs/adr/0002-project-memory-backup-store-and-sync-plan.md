---
title: ADR-0002：项目 Memory 全局化、备份与恢复实施方案
description: 在保持本地优先和 Task 验收语义的前提下，分阶段交付项目 Memory 的备份、恢复、集中存储与选择性同步
owner: maintainers
updated: 2026-11-30
---

# ADR-0002：项目 Memory 全局化、备份与恢复实施方案

> 开发侧实施计划，不发布为当前产品能力说明。
>
> - 状态：阶段 0–5 已实施
> - 决策 owner：maintainers
> - 调研日期：2026-11-21
> - 适用顺序：其他 Provider 与后续实时/多主同步仍须分别评审并明确批准后实施
> - 非目标：不得把其他 Provider 或实时/多主同步的目标架构当成已经实现的能力
>
> 历史状态注记（2026-11-30）：中央布局与迁移协议已由 ADR-0005 收敛，命令名称和协议标识已由 ADR-0007 改为 Kyrbis/KRX；本文的命令、bundle 标识和 `packages/harness` Owner 表均是实施时快照。当前 Runtime 位于 `packages/krx`，评测与测试位于 `packages/evaluation` 各被测模块就近的 `__tests__/`。本文保留用于理解决策演进，不再作为当前命令或路径指引。

## 1. 决策问题

需要同时解决四个相关但不等价的问题：

1. 如何统一备份不同项目中的 `.agent-docs`，并在另一台机器恢复；
2. 如何把本地 checkout 与可共享的项目 Memory 命名空间稳定关联；
3. 是否以及何时把运行时 Memory 从 `<project>/.agent-docs` 移到独立集中 store；
4. 如何避免把 Git 文本同步误用为 Task、Handoff 和验收证据的跨设备自动合并。

本方案采用以下总路线：

```text
统一导出与恢复协议
  → 验证单向云备份和换机恢复
  → 可选迁移到全局 projectMemoryStore
  → 仅对明确的 durable Memory 开放选择性同步
```

核心约束是：

> 全量备份不等于全量合并；可恢复不等于可无缝续接；稳定项目身份不替代工作区验收证据。

## 2. 当前事实与架构约束

### 2.1 当前实现的硬约束

1. Task ledger、`progress.md` 与 `core.md` 在同一个 `withMemoryLock`、`writeValidated` 事务中写入，见 `packages/harness/src/lib/task/task-store.ts`。
2. `readTask` 要求 ledger 内的 canonical `projectRoot` 与当前项目根一致；Task evidence 还要求当前 HEAD、workspace digest 和 scope digest 保持新鲜。
3. typed Memory writer 集中经过 `withProjectMemoryTransaction`，但 Memory、Task、bootstrap、search、health、validate、workflow 和 diagnostics 中仍有多处 `<project>/.agent-docs` 的路径推导。
4. bootstrap 当前是只读流程，不得在其中创建 binding、迁移目录、写索引或进行远端同步。
5. 各 Host 尚无统一的生命周期 hook，Runtime 以一次性 CLI 为主，不能直接把“后台同步永远会执行”当成现有事实。
6. 当前公开设计声明不提供云同步。引入 remote 必须作为可选产品能力及公开契约变更处理，不能视作内部实现细节。
7. 业务项目内 `.agent-docs/.gitignore` 和 `.ignore` 使用 `*` 自忽略。该规则不能直接原样搬入需要跟踪正文的独立 Git store。
8. SafePath、Memory 树、搜索及锁均独立限制 symlink，不能用一个 resolver 例外代替完整的路径安全设计。

### 2.2 必须保留的产品不变量

- 离线时 Memory、Task、搜索、验证和导出仍然可用，远端不是运行时控制面。
- Memory 继续是非权威线索，project/store manifest 不改变其事实等级。
- Task `complete` 只能由当前工作区的机械验收证据支持。
- 任何导入、迁移、绑定或同步不得自动把旧 evidence 变成当前有效验收。
- 只读启动不创建目录、binding、远端 ref 或新任务。
- 远端内容、导出包和同步树均是不可信输入，不按其中文本获得权限。
- 用户未明确开启前，不发生任何远端写入。
- 老项目默认保留现有目录，不在常规升级时自动搬迁。

## 3. 目标、成功指标与非目标

### 3.1 目标

- G1：用户能用一条命令导出一个项目能恢复的数据，并在另一目录或机器上生成恢复 proposal。
- G2：多个项目可以通过明确的 roots 批量发现和关联，不要求逐个项目手工输入 UUID。
- G3：首期即可获得可验证的单向 Git 备份；网络失败不阻塞本地 Memory 写入。
- G4：长期可迁移到独立 `projectMemoryStore`，使项目记忆集中、可浏览、可备份。
- G5：需要换机续接任务时，恢复 objective、acceptance、checkpoint 和 nextAction，在新工作区重新验证。
- G6：未来只对定义清楚的 durable Memory 开放选择性同步，冲突始终可见。

### 3.2 成功指标

每一阶段至少满足其退出标准；不得用后续阶段承诺替代当前阶段验收。

- 两个不同 absolute path、不同 HOME 的 checkout 可以恢复同一项目的 durable Memory。
- 同一路径、同一 HEAD、不同 OS/依赖环境的两个工作区不能通过复制 evidence 得到新 Task 的 `passed`。
- Git/global 目录不可用时，legacy 路径的现有行为保持不变。
- remote 缺失、remote 多候选、无 Git 项目均不会被静默误关联。
- 同步、恢复、迁移中断后能定位 pending、staging、备份及 recovery path，不能显示虚假 `complete/synced`。
- 多于一个项目不能因单一全局 manifest 或全局同步锁而互相污染；恢复和同步以 project scope 为隔离单位。

### 3.3 非目标

以下不作为本方案的首期或默认能力：

- 所有 `.agent-docs` 的多主实时同步；
- active Task、replace Handoff、有效验收 evidence 的跨设备共享；
- 全局 reader lease、generation 或分布式锁系统；
- 直接让云盘/坚果云同步 `.git`、SQLite、锁或搜索索引；
- 默认或强制的 `.agent-docs` symlink 布局；
- CRDT、中心数据库、新的 Agent Memory ontology；
- 将 Repository Map 直接改成设备 binding store；
- 本期实现 WebDAV、S3、OSS 或其他非 Git 存储 Provider；仅在架构文档中保留扩展边界，不预留未实现的公开入口。

## 4. 推荐的目标架构

### 4.1 三种身份各负其责

```text
projectId
  可共享项目 Memory 的命名空间；生成后不可变

workspaceId / bindingId
  当前设备上一次具体 checkout 的执行实例

projectRoot + HEAD + workspaceDigest + scopeDigest
  当前工作区验收证据的新鲜度依据
```

`projectId` 永远不用于替代 `projectRoot` 或验收 digest。`workspaceId` 是实现细节，不要求用户日常维护。

设备本地 binding 的建议语义：

```json
{
  "schemaVersion": 1,
  "storeId": "store_xxx",
  "projectId": "prj_xxx",
  "workspaceId": "ws_xxx",
  "projectRoot": "/canonical/local/path"
}
```

- binding 保存在 per-device `stateRoot`，不同步绝对路径。
- 首期可创建身份 registry，但不改变现有 Memory 读路径。
- 无 binding 的 bootstrap 可以读取 legacy `.agent-docs` 并报告 `unbound`，不得自动初始化。
- 远端 alias 只产生候选读写 proposal，首次建立实际关联必须显式确认。

### 4.2 全局 store 的阶段目标

只有阶段 3 被单独批准后，才启用以下目标布局：

```text
<projectMemoryStore>/
├── .harnessmith-store.json
└── projects/
    └── <projectId>/
        ├── project.json
        └── agent-docs/
```

约束：

- 不复用当前承载个人 profile 的 `runtime.memoryHome`。
- 不把所有项目写入一个每次变化的全局 `projects.json`。
- 每个 `project.json` 只保存本项目的 schema、projectId、displayName、remote aliases 等低频元数据。
- remote 索引和搜索索引都可从项目 manifest 与正文重建。
- central root 与 `legacy-project`、`global-personal` 在类型和初始化/校验规则上明确分开。

### 4.3 状态按一致性域分类

| 数据类型 | 默认导出策略 | 跨设备自动合并 | 恢复语义 |
| --- | --- | --- | --- |
| 显式选择的 `distilled/` durable Memory | 允许 | 后续按类型评估 | 恢复为同项目 Memory，仍非权威 |
| 已关闭 Task/Handoff、`_archive/` | 可作为只读历史 | 否 | 不作为当前活跃 Task |
| 原始 `inputs/`、`sessions/`、`evidence/` | 默认不包含；逐项目授权 | 否 | 只恢复脱敏且被授权的历史 |
| active `working/`、Task ledger、progress | 仅导出 transfer brief | 否 | 新建 Task，重新验收 |
| active Handoff | 仅导出 transfer brief | 否 | 显式绑定新 Task，不直接替换 |
| `core.md`、活动 core 引用 | 不作为迁移事实源 | 否 | 由当前有效内容重建/组合 |
| 搜索索引、remote 索引、设备 binding | 不导出 | 否 | 本机重建 |
| 锁、凭据、generation、临时 index | 永不导出 | 否 | 不适用 |

后续 durable/core 同步前，必须把“共享 Memory 入口”与“当前 workspace 活跃工作入口”在读取模型中分开，不能让另一设备的活跃 Task 自动进入当前视图。

## 5. 统一备份包与恢复契约

### 5.1 Backup Bundle

定义版本化的 `harnessmith-project-backup` bundle。格式由机器 manifest 和选中的普通文件组成，不把当前项目根 `.git`、锁或临时文件打入包中。

manifest 至少包含：

```json
{
  "format": "harnessmith-project-backup",
  "schemaVersion": 1,
  "bundleId": "backup_xxx",
  "project": {
    "projectId": "prj_xxx",
    "displayName": "harnessmith",
    "remoteAliases": []
  },
  "contentClasses": ["durable", "closed-history", "transfer-brief"],
  "sourceDigest": "<所选输入范围的内容 digest，仅用于漂移与漏备份核对>",
  "resources": [
    {
      "path": "distilled/example.md",
      "role": "durable",
      "encoding": "utf8",
      "bytes": 1234,
      "sha256": "<digest>"
    }
  ]
}
```

规则：

- `bundleId` 标识一次不可变导出；内容重复导出可提供内容 digest 去重，不能覆盖已有 bundle。
- `projectId` 可由首期身份 registry 分配；尚不强制日常 Memory resolver 使用它。
- remote aliases 经过 provider-specific normalizer，剔除密码、token、query、fragment；host/scheme 规范化不能无条件把仓库 path 转小写。
- 不默认记录绝对路径、设备名和用户名；恢复用 binding 在目标机单独建立。
- 不记录高频 `lastSeen`，避免访问本身制造备份差异。
- 资源路径必须 NFC 规范化、相对、无歧义；逐文件核对 digest、bytes、类型和预算。
- 业务项目内 `.gitignore/.ignore` 的 `*` 属于兼容规则，不作为普通 Memory 正文导出；typed store 在目标根重新生成正确的初始化/忽略语义。
- 拒绝 symlink、hardlink、gitlink、特殊文件、绝对路径、双路径碰撞和越界解压。
- manifest 与 bundle 必须经受管 schema、secret scan、文件数/深度/总字节预算及 bundle digest 校验；digest 只能发现损坏，不能证明来源可信、其中文字是事实或内容已经授权。若未来需要来源签名，另立 ADR 定义格式、密钥信任与轮换；未定义前不把签名作为验收门槛。

### 5.2 Restore Proposal 与 apply

恢复始终分为：

```text
inspect backup
  → 校验来源与内容
  → 生成 proposal
  → 用户选择/确认 project 和数据类别
  → owning store apply
  → 独立 verifier
```

proposal 至少绑定：

- proposalId、bundle digest、schemaVersion；
- source projectId 和 candidates；
- 资源数量、类别、总字节、排除项及敏感项；
- 目标 projectRoot、现有 Memory/Task 状态及冲突策略；
- 过期条件与 apply 前必须重新检查的 digest。

规则：

- 目标有未识别或已修改内容时拒绝静默覆盖。
- 同 remote 唯一命中可以作为高置信度默认候选；多候选、无 remote、worktree 歧义必须由用户决定。
- `apply` 重新核验 bundle 与目标状态，失败保留原文件与精确 recovery path。
- 恢复通过 typed writer 创建/协调文档，不在绕过 owning store 的情况下直接展开 tar。
- Memory `source-of-truth: false` 不因为远端备份或完整校验而改变。

### 5.3 Task 与 Handoff 的 transfer 语义

不迁移 active ledger 以延续旧验收，而是导出恢复摘要：

- objective；
- acceptance 的定义；
- checkpoint、nextAction；
- source task ID 和来源引用；
- 必要的脱敏工作上下文。

apply 时：

1. 创建新的本地 Task ID；
2. 将来源 Task 和 evidence 作为历史指针，不作为当前验收；
3. 所有 acceptance 重新置为 `pending` 或无法判定的 `inconclusive`；
4. 不允许导入的 evidence 支持 `complete/passed`；
5. 在新 checkout 中重新运行 verifier；
6. Handoff 只在成功创建并关联新 Task 后更新引用，不产生 `orphan-task-reference`。

即便源/目标路径、HEAD 和文件内容相同，也不允许旧验收直接在新 Task 中生效，因为 OS、依赖、工具链及执行环境可能不同。

## 6. 模块与依赖边界

| 能力 | Owner | 说明 |
| --- | --- | --- |
| 身份分配、binding、store resolution | `packages/harness/src/lib/` | 宿主中立；不能从 `dirname(memoryRoot)` 反推项目身份 |
| Backup Bundle、校验、export/restore | Harness owning store + transaction | 使用 typed writer 和现有预算/原子写/回滚 |
| outbox、备份状态、恢复 journal | per-device `stateRoot` | 不进入共享正文 |
| `project`、`backup` 命令 | `packages/harness/src/commands/`、`program/` | 只组合用例，不直接承担底层变更 |
| Runtime 命令白名单、参数、帮助、打包 | `packages/cli/src/runtime/` 与入口相关测试 | 新增 `backup` 时同步更新；不为绕过注册而伪装成 memory writer |
| Host 权限、宿主配置及说明 | 外层 Adapter | 不拥有 store、projectId 或同步领域模型 |
| 通用 provider 接口 | Runtime `lib/backup/` | 先实现 BackupProvider，不预设完整 SyncProvider |
| 未来 OS 定时服务 | 独立外层集成 | 不进入首期，不引入运行时 daemon 依赖 |

通用基础设施优先复用现有依赖：Commander、execa、tar、fdir、Ajv、Secretlint、proper-lockfile、write-file-atomic 及当前 Git 环境清洗。预算、路径边界、一致性域、Task 验收和 error semantics 仍由 Harness 领域代码负责。

## 7. 分阶段实施计划

### 阶段 0：基线、决策与工作拆分

#### 工作项

- 评审本 proposal，确认“统一备份与换机恢复”先于“全局 live store”。
- 以 ADR 或后续提案单独决定：远程能力范围、隐私默认值、是否进入 live store。
- 固定一个干净、可验证的源代码基线；不得把其他并行质量改造成果当作本功能已验证证据。
- 拆出以下独立 Issue：bundle/restore、Git backup、identity/binding、resolver migration、central store、durable sync、projection。

#### 退出标准

- 每个 Issue 都有 scope、非目标、验收和回滚边界。
- 明确默认不导出原始敏感归档、不同步 active Task、不改 symlink 布局。
- 阶段 3/4 未因阶段 1 开始而自动获得实施授权。

### 阶段 1：Backup Bundle、身份 registry 与本地恢复

#### 工作项

1. 定义 bundle、manifest、proposal 和 restore result schema。
2. 实现 projectId 分配、设备本地 registry、remote alias normalization 和候选索引。
3. 实现所选 durable/closed-history/transfer-brief 的分类导出。
4. 实现 proposal-first restore、typed apply、冲突拒绝、独立验证和恢复报告。
5. 实现基础 `project list/status/bind` 与 `backup export/inspect/restore`；roots 仅取用户明确授权的路径。
6. 保留现有所有运行时 Memory/Task 路径和 acceptance 行为。

#### 退出标准

- 本地 create → export → 新 HOME/不同路径 inspect → proposal → apply → verify 闭环通过。
- durable Memory 能恢复，active Task 只新建 transfer Task 且原 evidence 不可关闭新 Task。
- 未授权原始 inputs/sessions/evidence 不出现在 bundle。
- 任意资源 hash、路径、类型或目标状态不符均 fail closed。
- 现有项目内 `.agent-docs` 位置及 legacy writer 行为无变化。

### 阶段 2：Git BackupProvider 与自动备份

#### 工作项

1. 新增独立 backup repository，`.git` 在任何 Memory 扫描根之外。
2. 实现 `backup remote set/status/run` 和 `backup restore`；remote 不嵌入凭据。
3. 每设备只更新自己的备份 ref，例如 `devices/<deviceId>/main`；其他项目、其他设备的 ref 不得被覆盖。
4. 本地写入成功后记录 pending；`backup run` 必须通过有界 reconcile 对比当前输入范围的 source digest 与最近成功 bundle 的 source digest，补记已提交但尚未进入 outbox 的变更，不能只消费已有 pending 文件；`backup status` 用同级只读比较报告 drift，不得把上次成功显示成当前已备份。同步操作在网络前离开 Memory 写事务，采用有界超时、退避和 `GIT_TERMINAL_PROMPT=0`。
5. 自动备份仅由显式 `backup enable` 开启，先展示资源范围、目标 remote 和数据类别。
6. `backup enable/disable/status` 保存在设备配置中，不以 Memory 文档重新推导未来权限。
7. 自动触发只承诺显式启用后，在受控 Runtime 调用写入成功及其收尾调度中执行 opportunistic、best-effort 备份；没有 Host hooks 或后台调度时不得宣称全量实时同步，也不得承诺进程崩溃后无需任何后续 Runtime 调用即可恢复。

#### 退出标准

- 开启前无远端行为，开启后可推送自己的备份 ref，禁用后不新增后台写入。
- 离线、认证失败、non-fast-forward、进程中断不会让本地 Memory 写入回滚或显示为失败。
- 不把其他设备的变更自动合并进活跃项目；恢复仍由显式 restore proposal 执行。
- `.gitignore/*` 不会阻止 central backup 正文进入快照；不扫描或同步 `.git`、锁和缓存。
- 在两个隔离 HOME 和两个本地 bare remote 客户端 fixture 中完成备份与恢复，不进行真实公网写入。

### 阶段 3：统一 resolver 与可选全局 live store

#### 3A：无行为变化的上下文重构

先引入类型化 `ProjectMemoryContext`：

```text
rootKind: legacy-project | central-project | global-personal
projectRoot
projectId
workspaceId
memoryRoot
storeId / binding
resolution: legacy | bound | inferred | unbound | ambiguous | conflict
```

用它替换 Memory、Task、bootstrap、search、health、validate、workflow、diagnostics、promotion、curation，以及阶段 1/2 新增的 backup export/restore、Git provider 和 outbox 快照中的路径反推。

退出标准：默认仍返回 `<project>/.agent-docs`，现有测试保持行为兼容，阶段 3B 未改造完成前不得声称支持 central root。

#### 3B：身份启用与整根迁移

1. 开放 project binding、missing/unbound/ambiguous/conflict 状态。
2. 整项目迁移，保持 Task、progress、core 的原有事务联系，避免半拆 store。
3. migration 使用 proposal → staging → 校验 → apply → 保留备份 → 独立验证。
4. central project 的新 rootKind 采用独立于业务项目的 ignore/health 规则。
5. 同机项目移动通过显式 `project move` 与 Task rebase 事务处理；不能由 resolver 静默修改 evidence。

项目移动或 active Task rebase 时：

- 保留旧 projectRoot 和证据历史；
- 由 owning Task store 重新建立当前 canonical root；
- 旧验收不再支持当前 complete，必须按当前状态重新验证；
- 不能以 UUID 替代上述流程。

#### 阶段 3 总退出标准

- legacy 项目不升级、不自动迁移。
- 单项目 store init/migrate/rollback/verify 闭环通过。
- Memory typed writer、Task、bootstrap、health、search 和 diagnostics 只读同一 context，不出现新旧根混读。
- central/legacy 两种 root 都完成 export → restore → verify 与 Git backup/restore；迁移回滚后再次创建备份，证明 provider 输入根和 restore 目标根均与当前 context 一致，不读旧副本、不写双份。
- 新机器 restore 不直接把异地 active ledger 当作本地可关闭 Task。
- 覆盖项目目录移动、同 basename、无 remote、remote 改名、多 clone、linked worktree、大小写/Unicode 路径等场景。

### 阶段 4：durable Memory 的选择性同步（独立 ADR 后启动）

#### 进入条件

- 阶段 3 已证明全局 store 仍有必要且恢复稳定；
- 已有 durable/closed/workspace 的读取分类；
- active 与 shared core 能分别组合，不会把其他 workspace 的活跃 Task 注入当前视图；
- 已定义只有一个项目失败时的局部状态与恢复，不实行无关项目全局停机。

#### 工作项

- 只选择 additive/append 或定义了冲突策略的 durable 类型。
- 远端树先在隔离 staging 中完成类型、路径、schema、身份与删除变更检查，绝不直接 checkout 到活跃 store。
- active working、replace Handoff、当前 evidence、设备状态、core active 区域均不在自动 apply 范围内。
- apply 在项目 idle/停止写入的边界内执行；网络 idle 检查不复用 Memory 的写锁等待。
- 需要跨 reader 一致性时，先在独立设计中提出 revision/checkpoint，不能在无证据情况下引入全局 generation/lease 系统。
- 冲突默认 fail、保留双方与恢复路径，不采用 `newer-wins`、`-X ours/theirs`、force-push 或静默标量 LWW。

#### 退出标准

- 只允许明确列入 allowlist 的 durable 类型双向同步。
- 任一冲突均阻止对应项目的 apply，本地仍可用；其他项目不因无关全局 diverged 被错误接管。
- 并发修改、删除传播、身份变更、非法文件类型、远端篡改都有回归证据。

### 阶段 5：可选 projection 与其他 BackupProvider

#### 软链/目录投影

这是独立兼容功能，不是 global store 或备份的前置条件。只有在确有 IDE 使用价值时：

- 优先研究 binding + 真实工作目录投影；
- 只允许受控根级 projection，内部继续拒绝任意 symlink；
- 每次打开核对 binding ID 与 target ID；
- 指向不同 ID 的 managed link 使 bind/link fail closed；
- 处理 broken link、父仓库未跟踪条目、Windows junction/reparse point 和 Host sandbox 权限。

#### 其他 provider

本期不实现 WebDAV、坚果云、S3、OSS 或其他非 Git 存储 Provider。后续扩展按 ADR-0004 的独立授权流程设计，复用 provider-neutral bundle、identity、digest 和恢复边界；不直接同步 `.git`、工作树文件集合、锁或数据库，不预留未经实现的公开入口。

## 8. 建议的命令与产品语义

`project list/status/bind/reconcile` 与 `backup export/inspect/restore` 已在阶段 1 实现；`backup remote set/enable/disable/run/status` 与 Git 设备 ref 恢复已在阶段 2 实现。统一 Memory context、`project store init/migrate/verify/move` 与受控 `project projection` 已在阶段 3/5 实现；`backup sync` 已在阶段 4 实现 typed durable Memory 的 staging/proposal/apply。Git 是当前唯一具体 BackupProvider；WebDAV、OSS 等其他存储实现已按 ADR-0004 撤回，未来扩展和实时/多主同步语义不改变当前命令契约。

```bash
# 项目发现与显式关联
harnessmith project list
harnessmith project status --project .
harnessmith project bind <projectId> --project .
harnessmith project reconcile --roots ~/work --dry-run
harnessmith project reconcile --proposal <proposalId> --yes

# 统一备份与恢复
harnessmith backup export --project . --profile durable
harnessmith backup inspect <bundle>
harnessmith backup restore <bundle> --project . --dry-run
harnessmith backup restore <bundle> --proposal <proposalId> --yes

# Git 备份配置与运行
harnessmith backup remote set <url>
harnessmith backup run
harnessmith backup enable
harnessmith backup disable
harnessmith backup status --json
```

语义约束：

- `remote set` 只配置连接，不等于上传授权。
- `enable` 是对指定 provider、remote、项目范围、数据类别和自动备份行为的用户级选择，不是 Memory 中存储的通用未来授权。
- `bind` 只处理无内容冲突的关联；存在普通 `.agent-docs` 或目标冲突时必须进入 export/restore/migrate 流程。
- `reconcile` 扫描用户指定 roots，唯一 remote 可批量确认，其他状态分类展示，绝不默默挑选。
- `backup run` 先通过 sourceDigest reconcile 补记漏备份变更，再备份 pending 快照；`backup status` 只读报告 drift，并区分本地已写、pending、上传成功、offline、auth-required、conflict 和 failed。
- 在真正交付双向能力前，不把 `backup` 改名为 `sync`，不向用户暗示已经自动收敛。

## 9. 事务、并发与失败恢复

### 9.1 锁和网络

- Memory/Task 写入继续使用 owning lock、顺序原子替换和整体验证。
- export 只在项目 owning lock 内创建一致快照；跨多个项目时逐项目提交，不声称全店原子快照。
- fetch/push/provider HTTP 不在 `withMemoryLock` 内执行。
- apply restore 前重新检查 source digest、目标 generation/状态和路径身份。

### 9.2 Journal 与 partial failure

每类多步骤操作都记录 operation ID、当前步骤、输入 digest、目标 ID、临时位置、备份位置和恢复方式：

- export；
- restore；
- bind/reconcile apply；
- migrate；
- Task transfer/rebase；
- backup run；
- 未来 selective-sync apply。

失败分类至少包括：

```text
pending
retryable-offline
auth-required
conflict
validation-failed
partially-applied
rollback-incomplete
complete
```

进程重启后先读取未完成 journal 并进行幂等恢复；对平台不支持的恢复原语返回 blocked/inconclusive，不自动删除未知内容，也不重复创建 projectId 或 Task。

## 10. 安全、隐私与信任

1. 默认最小数据集：原始 inputs/sessions/evidence 不因存在全局 backup 而自动上云。
2. 开启备份前列出项目、内容类别、文件数、字节和目标；敏感归档必须逐项目授权。
3. secret scan 在创建 bundle 与每次远端备份前运行，命中已知凭据时阻止导出或远端传输，本地 Memory 写入不回滚。
4. 私有 Git 仓库不是端到端加密；不同信任域需要独立 provider repository，不能靠一个 allowlist 伪装访问隔离。
5. 删除文件不删除 Git 历史或备份对象。密钥/凭据泄露处置不属于自动同步操作。
6. 任何 bundle、Memory、remote manifest 或手写的 authorization 字段都不能获得代码执行、外链读取、provider 切换、secret 放行或 Task complete 特权。
7. restore 内容按不可信输入处理；路径、文件类型、schema、关系、预算和 safe extraction 全部复检。
8. root projection 不额外创建 Host 沙箱权限；全局 store 的外部读写必须通过明确的宿主能力配置获得。

## 11. 测试与验收矩阵

### 11.1 单元与契约测试

测试就近放在 `packages/harness/src/__tests__/`、`packages/cli/src/__tests__/` 和必要的 `evals/__tests__/`。

- bundle schema、digest、路径与预算、未知版本、未知资源 role；
- selection 默认不包含敏感原文、root ignore 规则差异、无 symlink/特殊文件；
- identity 唯一性、remote normalization、旧 alias 保留、无 remote、多 remote；
- unique/ambiguous/conflict/unbound 的 binding 结果；
- restore proposal 过期、目标 drift、内容篡改、重复 apply 与 rollback；
- active Task transfer 后 acceptance 全为 pending/inconclusive，旧 evidence 不可 close；
- Handoff 不会形成孤儿 Task 引用；
- Runtime 新命令注册、参数 forwarding、错误码和本包 bundle 一致性。

### 11.2 集成与故障注入

- 不同 HOME、不同 absolute path、不同项目 basename；
- 相同 absolute path/HEAD/文件内容但环境不同的 Task 恢复，必须重新验收；
- paused/crashed export、restore、migration、reconcile、backup；
- 空 remote、其他 store remote、unrelated history、non-fast-forward、认证失败、离线和超时；
- 多项目 export 部分失败，其他项目状态不被污染；
- write 后 pending、进程退出后 pending 恢复，以及 write 正在发生时导出的一致性；
- Memory commit 成功后、pending 落盘前崩溃，且之后没有新 Memory 写入：下一次受控调用的 `backup run` 必须补记漏备份变更，`backup status` 必须只读报告 drift，而不是沿用上次成功状态；
- central/legacy 两种 root 的 backup/restore、迁移后再次备份，以及迁移回滚后再备份；
- case folding、Unicode NFC、路径深度和文件预算；
- symlink、junction、特殊文件、恶意 remote/manifest、危险 bundle path；
- 可选规模场景：在用户指定 roots 下批量发现 200 个轻量测试仓库，记录发现、索引重建与 proposal 的耗时/内存，防止每次启动 O(N) 扫描。

### 11.3 验证命令

按阶段运行与变更匹配的定向测试，并至少执行：

```bash
pnpm run test:harness
pnpm run check:docs
pnpm run preflight
pnpm run test:coverage
npm pack --dry-run
```

如引入新文档、Host 行为或同步生命周期：

- 更新中英文公开说明与 capability-evidence；
- 更新 `template/` 中的 owner 文档但保持宿主中立；
- 添加真实 Host 行为场景，不能仅靠 scenario contract 代替行为证据；
- 确保 fixture 的写入只发生在任务临时 HOME 和测试专用 remote。

## 12. 回滚、退出与版本策略

- 任何阶段均可关闭新功能，legacy `.agent-docs` 保留原行为。
- 阶段 1/2 的退出只需停止远端备份并保留本地导出；不要求迁移回文件系统。
- 阶段 3 的 central-store 退出必须提供逐项目导出回 legacy proposal，不能仅靠“关闭 central”假定恢复。
- 所有版本升级先验证 schema、生成 proposal、保留来源备份，并由用户 apply；历史数据不随 CLI 安装器自动迁移。
- Host 配置变更与实际 store migration 是独立事务，部分完成必须明确报告。
- 未完成的 phase 不标为 implemented，不写入当前产品能力的已验证清单。

## 13. 风险、未决问题与决策 owner

| 未决问题/风险 | 当前建议 | 决策点/owner |
| --- | --- | --- |
| 全局 live store 是否仍是硬目标 | 先用阶段 1/2 验证备份与恢复价值 | maintainers；阶段 3 前复审 |
| 用户是否接受 remote 产品边界变化 | BYO remote、默认禁用、核心离线可用 | 产品 owner；进入阶段 2 前批准 |
| 原始输入/会话是否可云备份 | 默认不包含，逐项目显式授权 | 产品+安全评审 |
| core 与 shared/workspace 如何分区 | 先本地重建；实时 durable 同步前单独定稿 | Runtime owner；阶段 4 前置 |
| active Handoff 如何跨设备恢复 | transfer brief + 新 Task + 重验 | Task/Memory owner |
| Git 每设备 ref 与逐项目 bundle 的最终组合 | 首先保证恢复和失败隔离，再确定 transport | Backup owner；阶段 2 实测 |
| 自动备份如何触发且不误称闭环 | Runtime-managed writer 后 best-effort，不引入必需 daemon | Runtime/Host Adapter owner |
| 是否需要 projection | 先做无 symlink 方案，验证 IDE 真实需求 | Host owner；阶段 5 复审 |
| 多项目、长历史对性能的影响 | 有界扫描、项目级隔离、可重建索引，规模实测 | Backup/Search owner |

## 14. 被否决的实施路线

1. **直接用 remote/path hash 作为永久身份**：远程与位置会变化，且无法区分所有 clone/worktree 语义。
2. **首期直接迁移全部 .agent-docs 并自动同步**：忽略它们包含工作状态和敏感历史，而非一种统一的 durable 数据。
3. **复制 task.json 和 evidence 后在新环境继续 complete**：破坏当前验收与跨环境证明边界。
4. **以全局 manifest、全局 generation/reader lease 简化实现**：会引入未验证的分布式协调成本，并放大不相关项目的故障半径。
5. **以 symlink resolver 例外支持全部布局**：无法覆盖 SafePath、锁、搜索和 Host 权限边界。
6. **以 CRDT 或自动文本合并保证正确**：自动合并不能判断 Memory 事实、工作区所有权与验收语义；普通标量 LWW 还可能静默选错值。
7. **云盘直接同步 store 与 .git**：可能产生半更新 refs、对象和索引；普通文件同步不理解仓库或应用事务。

## 15. 依据与适用范围

### 当前代码依据

- `packages/harness/src/lib/task/task-store.ts`
- `packages/harness/src/lib/task/task-evidence.ts`
- `packages/harness/src/lib/project/project-memory.ts`
- `packages/harness/src/lib/memory/core/memory-path.ts`
- `packages/harness/src/lib/memory/core/memory-write.ts`
- `packages/harness/src/lib/filesystem/safe-path.ts`
- `packages/harness/src/lib/filesystem/user-data-lock.ts`
- `packages/harness/src/commands/bootstrap/bootstrap.ts`
- `packages/cli/src/runtime/runtime-entry.ts`
- `packages/cli/src/portable-config/portable-config-contract.ts`
- `template/skills/agent-harness/docs/core/harness-cli-architecture.md`
- `template/skills/agent-harness/docs/standards/project-agent-docs.md`
- `apps/docs/site/zh/concepts/design-principles.md`

### 外部参考

以 2026-11-21 调研结果为准；以下方案提供局部先例，不要求引入其 ontology 或运行时：

- Letta MemFS：Git-backed Markdown Memory 与真实 checkout 投影，<https://docs.letta.com/concepts/memfs>
- basic-memory：外部 project UUID、可重建索引、additive push/pull、冲突默认中止，<https://docs.basicmemory.com/cloud/cloud-sync>
- dstask：UUID 对象与不同步 context 的分层，<https://github.com/naggie/dstask>
- Git FAQ：正常 push/fetch、文本存储及不通过云盘文件同步 Git 仓库，<https://git-scm.com/docs/gitfaq>
- Obsidian/Joplin：自动文本合并的冲突与恢复风险，<https://obsidian.md/help/sync/troubleshoot>、<https://joplinapp.org/conflict/>
- TaskChampion/Automerge：操作同步及其冲突/失败/标量合并语义，<https://gothenburgbitfactory.org/taskchampion/http.html>、<https://automerge.org/docs/reference/documents/conflicts>

本文件的阶段 0–5 已完成实现与定向验证。后续其他 Provider、实时或多主同步仍须独立设计与批准；当前 durable sync 仅提供显式 proposal/apply，不表示自动收敛。
