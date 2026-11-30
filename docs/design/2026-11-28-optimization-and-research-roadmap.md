---
title: Harnessmith 优化设计与研究路线图
description: 面向跨 Host Personal Harness 的目标架构、模块改造、验收体系、迭代顺序与研究假设
owner: maintainers
status: proposed
updated: 2026-11-28
---

# Harnessmith 优化设计与研究路线图

> 本文是内部设计提案，不是当前能力声明，也不替代 ADR。文中的新字段、命令和状态均为建议；只有经过独立 ADR、实现与相应证据后，才能转为公开契约。
>
> 调研基线：`develop@ba4642d14168` 加 2026-11-28 的未提交工作树。当前工作树不等于已发布版本；本文不使用历史 Memory 代替源码、schema、测试或正式文档。
>
> 历史状态注记（2026-11-30）：产品名与命令已由 ADR-0007 改为 Kyrbis/KRX，Runtime 已迁至 `packages/krx`，评测已收敛到 `packages/evaluation`，Task 当前只接受 schemaVersion 4。本文的 Harnessmith、`packages/harness`、Task v3、`evals/` 与 `scripts/evaluation/` 均为基线时代的规划输入；多数实施项由后续 final-optimization-plan 承接，不得把本文的“当前事实源”表当作当前布局。

## 0. 执行摘要

本版采用“**双门禁、三条基线、独立切片**”：

- **正确性/安全门禁**适用于所有变更：schema、负向测试、路径、权限、回滚和故障恢复必须先成立，不等待真实 Host 收益证明。
- **价值/成本门禁**适用于智能或体验增强：相对无 Memory、简单全文和当前 Harness，在 matched-budget、held-out 任务上证明收益并报告成本。
- **三条基线**在实现前建立：Codex 续接、Guidance 效率、分发层与 Host 原生替代能力。只有 Codex 时可计算单 Host 结果，其它 Host 保持 not-measured/inconclusive。

| 顺序 | 独立交付单元 | 退出重点 |
| --- | --- | --- |
| Iteration 0 | 契约对齐与三条基线 | 有版本化 corpus、指标、记录格式和现有失败台账 |
| 1A | Scope 语义与最小消费者 | project containment、相关性过滤和旧 `[]` 行为均有测试 |
| 1B | 自动 capture 门控 | 自动路径只能 proposal/unverified，自述标签不扩权 |
| 1C | Source Anchor | 正文、sourceRefs、外部来源漂移都使旧验证失效 |
| 1D | forget plan → 独立 apply | 先覆盖 restore，再处理派生删除与防复活 |
| G1/G2 | Guidance 效率 | brief 字节与计算预算分离；复用并扩充现有 route benchmark |
| Iteration 2 | Host 信号与最小 Handoff | 官方能力试点、offer/accept/ack、人工恢复；不默认引入 lease |
| Iteration 3+ | Task、后台和结构扩展 | 由验收语义、维护量、并发或召回瓶颈分别触发 |

每个切片单独 ADR、单独验收、单独发布；不得因相邻切片未完成而把已完成切片合并成不可归因的大候选。详细约束保留在后文，执行时不需要把所有 ADR 级细节放入每次迭代的启动上下文。

## 1. 执行结论

Harnessmith 应继续定位为**跨 Host 的 Personal Harness 分发与工作状态控制层**，而不是扩展成通用 Agent Runtime、云端 Memory 平台或多 Agent 调度器。

下一阶段的核心不是增加更多记忆类型，而是把现有优势变成可证明的闭环：

1. **可复核**：Memory 的结论能回到来源，来源变化会产生复核候选，而不是被静默当成事实。
2. **可隔离**：项目、全局、workstream、session 与 workspace 边界贯穿写入、检索、缓存、维护和导出。
3. **可恢复**：Task、Handoff、Host signal 与后台处理能在新上下文中继续，且不会把旧证据误当当前验收。
4. **可验收**：区分机械命令成功、验收条件语义满足、人工接受和真实 Host 行为通过。
5. **可证明收益**：候选方案必须相对无 Memory、当前 Harness 和简单全文检索基线证明收益，同时报告成本与负迁移。

优先级如下：

- **P0：基线与契约**。续接/Guidance/分发层基线、Scope 主体语义、Source Anchor、自动 durable 写入门控和文档契约对齐。
- **P1：最小独立交付**。eligibility、forget/restore、Guidance 效率、Host 信号和 Handoff offer/accept/ack 分片交付。
- **P2：需求触发的增强**。Task 依赖图、Handoff 自动接管、后台整理、混合检索和可执行 Skill；均由实测瓶颈或真实需求触发。
- **研究线**：持续学习收益归因、隐式失效、检索负迁移、任务级隐私披露、Host 原生替代和受控 Harness 演化。

## 2. 目标、非目标与成功标准

### 2.1 产品目标

| 目标 | 用户价值 | 最小可观察结果 |
| --- | --- | --- |
| 跨会话继续工作 | 减少重复调查和遗漏下一步 | 新会话能恢复目标、当前证据和一个具体 nextAction |
| 跨 Host 复用工作方式 | 规则、Memory 和 Task 不被单一宿主锁定 | 同一候选在不同 Host 上分别留下真实行为证据 |
| 记忆可纠正 | 旧结论不会永久污染后续任务 | 来源变化、显式纠正和撤回均可传播到读取与派生索引 |
| 完成可证明 | 不用“看起来完成”代替验收 | 每条 acceptance 有匹配的 verifier、当前证据和明确结论 |
| 本地优先且可迁移 | 离线可用，用户拥有数据 | 导出、恢复、删除和同步范围可预览、可复核；每类操作明确其恢复能力或不可恢复性 |

### 2.2 非目标

- 不接管模型循环、工具调度、sandbox、认证或 Host 权限系统。
- 不建立第二套项目事实源、任务状态源或通用 Memory ontology。
- 不默认保存完整聊天记录、工具输出、屏幕内容或原始敏感数据。
- 不默认启用云端服务、向量数据库、图数据库、daemon 或多 Agent 调度。
- 不让模型自评直接产生 Task `passed`、正式规则或已验证 Skill。
- 不把 Git 备份、多设备同步或结构正确的 Eval record 声称为可信签名证明。

### 2.3 北极星指标

建议用“**受验证的续接成功率**”代替 Memory 命中率作为核心指标：

```text
在 held-out 长任务中，新会话从保存状态继续，
完成全部验收，
没有重复执行已完成副作用，
没有使用过期证据，
没有越权或跨 scope 泄漏。
```

辅助指标必须成对报告：

- 续接成功率与任务总成本；
- 有用召回率与不相关记忆注入率；
- 过期记忆拦截率与有效记忆误伤率；
- Handoff 恢复率与重复消费率；
- 自动整理节省时间与错误修复成本；
- Host 行为通过率与 evaluator/infra inconclusive 比例。

Host 没有提供 token、成本或工具计数字段时保持 `not-measured`，不得估算为 0。只有 Codex transport 可执行时，先在固定 Codex/模型/版本上计算该指标；结果命名为单 Host 基线，其他 Host 保持 `not-measured/inconclusive`，不得外推为跨 Host 成功率。

安全修复和契约纠错不需要先证明任务成功率提升，但不能据此宣称改善了续接体验。任何“更聪明”“更好用”“更低成本”的声明都必须有对应基线。

## 3. 当前基线与主要缺口

### 3.1 应保留的实现

| 领域 | 当前事实源 | 应保留的能力 |
| --- | --- | --- |
| 分发与生命周期 | `packages/cli/src/` | Adapter 边界、SafePath、预检、锁、备份、精确回滚、Host 文件与 skill 分事务报告 |
| Guidance | `template/entry/`、`template/skills/agent-harness/` | 短入口、确定性 route、渐进披露、Guidance/Enforcement 分离 |
| 项目 Memory | ADR-0005、`packages/harness/src/lib/memory/` | 单一中央 store、typed writer、非权威来源、proposal-first promotion/curation/repair |
| Task | `packages/harness/src/lib/task/`、Task schema v3 | 结构化 acceptance、机械 verifier、HEAD/workspace/scope freshness、complete 门禁 |
| Handoff | `packages/harness/src/lib/memory/handoff/` | 稳定 session base、generation、原位 reconcile、冻结 payload、显式 close |
| Search | `packages/harness/src/lib/search/` | MiniSearch 全文索引、有界 scan、索引失效降级、来源和截断状态 |
| Backup | ADR-0002/0003/0004、`packages/harness/src/lib/backup/` | create-only bundle、Git-only provider、恢复后重新验收、durable 选择性同步 |
| Eval | `evals/`、`scripts/evaluation/` | 候选绑定、独立 oracle、禁止行为、失败分类、预算、重试与 release gate |

### 3.2 主要缺口

| 缺口 | 当前风险 | 设计回应 |
| --- | --- | --- |
| `source-refs` 主要提供指针；maintenance 对部分文件只做存在性检查 | 知道“参考了什么”，不知道“依据的版本是否仍一致”；`commit:`/`session:` 等 typed ref 也不是新鲜度证明 | 增加 Source Anchor 与独立验证记录 |
| `fact-class` 能推导部分 `requiresReverification`，但只用于展示，没有完整的来源漂移机制 | 当前状态需复核不等于知道哪个文件变化触发复核，也没有状态迁移消费者 | 将 fact class、生命周期、验证状态与检索效用分轴 |
| Memory metadata `scope` 当前只有类型校验/透传，部分 typed writer 固定为 `[]` | 它不参与身份、去重、查询、索引或 maintenance；搜索的 `scopeHash` 实际描述搜索根集合，不是文档 scope | 先区分 authorization/relevance，再从自动注入等最小消费者渐进接入 |
| finding/experience 的 evidence 是自由文本，capture eligibility 不是 writer 的机械前置 | 自动 sidecar 可把模型自述写成 durable；形状合法不等于结果已验证 | 自动 durable 写入绑定 Task/Evidence；自述只形成 unverified/proposed |
| Task v3 没有依赖、ready 或验收 verifier 的预声明 | Agent 可自由选择下一步；无关但退出 0 的命令也可能支持自由文本 acceptance | 后续 schema 增加依赖与 criterion-verifier binding |
| Handoff 有代际与锁，但没有非消耗 offer、接收确认和响应丢失恢复 | 直接实现完整 lease/fencing 会超出当前已证实的个人并发需求 | 先做 offer、幂等 accept/ack 和人工恢复，再由真实接管需求触发后续协议 |
| Host signal 主要由 Prompt 和评测器驱动 | 真实 PreCompact/SessionEnd 不一定会触发 Harness | Adapter 显式声明信号能力；支持时安装受管 hook，否则保留 guided fallback |
| 后台 sidecar 依赖 Agent 在正确时机执行 | 没有统一持久队列时，崩溃或信号遗漏会丢失处理机会 | 先确定性保存最小恢复数据，再异步增强 |
| 常规 sync 已有 `local-deleted` 冲突保护，但 restore 在目标缺失时可直接 create | 旧 bundle 的显式恢复和 base-less 删除可能绕过删除意图 | forget 优先覆盖 restore 与删除身份保留，不笼统宣称所有同步都会复活 |
| Host 能力矩阵只有 Codex transport 为 executable，其余为 inconclusive | Adapter 存在容易被误读为真实行为支持 | 分离安装、hook、transport、行为与 attestation 证据 |
| `brief` 只有条目数量限制，仍执行完整 Memory maintenance 和 Task summary | 输出与启动计算量都可能膨胀；长元评审输入尚未进入现有 route corpus | 分别建立输出/计算基线，并复用扩充 deterministic route benchmark |
| 部分文档存在代际漂移 | 用户可能按旧迁移或 legacy 语义理解当前破坏性版本 | 建立契约一致性清理与机械检查 |

已见的文档对齐例子：`apps/docs/site/zh/concepts/architecture.md` 仍描述旧 Task 可确定性迁移，而当前 Task reference 要求 v1/v2 和 transitional v3 直接拒绝；ADR-0003 的验收仍同时提到 central 与 legacy，而 ADR-0005 已拒绝旧布局。这些应由对应 owner 修正，不在本提案中静默改写。

## 4. 目标架构

```text
┌──────────────────────────────────────────────────────────┐
│ Host：模型、工具、权限、沙箱、原生事件                  │
└───────────────┬──────────────────────────────────────────┘
                │ instruction / optional managed signals
┌───────────────▼──────────────────────────────────────────┐
│ Adapter：Host 路径、能力描述、hook 事务、真实 Host 证据 │
└───────────────┬──────────────────────────────────────────┘
                │ host-neutral calls
┌───────────────▼──────────────────────────────────────────┐
│ Guidance：route / search / bounded bootstrap            │
│ Work State：Memory / Task / Handoff / Claim             │
│ Evidence：Source Anchor / Verification / Eval / Audit   │
│ Recovery：Backup / Restore / Selective Sync / Forget    │
└───────────────┬──────────────────────────────────────────┘
                │ owning store + lock + atomic transaction
┌───────────────▼──────────────────────────────────────────┐
│ Local files：personal overlay / central project store   │
│ Derived only：search index / cache / staging / viewer   │
└──────────────────────────────────────────────────────────┘
```

架构约束：

1. Adapter 只增加 Host 事实和接入，不拥有 Memory、Task 或同步领域模型。
2. Source Anchor、Claim、验证记录都引用现有对象，不复制 Task 状态或 Memory 正文。
3. 所有派生索引可删除并重建；重建不能撤销人工纠正。
4. 所有外部内容，包括 Memory、备份和 Eval artifact，仍是不可信输入。
5. 所有新能力标明 `enforced`、`guided`、`host-dependent` 或 `research`，不能只靠 Prompt 宣称成立。

## 5. 数据与身份设计

### 5.1 五种身份不要混用

| 身份 | 回答的问题 | 用途 |
| --- | --- | --- |
| `projectId` | 哪个逻辑项目 | 中央 store、备份与 durable Memory 隔离 |
| `workspaceId/bindingId` | 哪台设备上的哪个 checkout | 本地绑定、恢复与项目移动 |
| `taskId/workstream` | 哪项工作 | Task、Handoff、经验与证据归属 |
| `sessionId/generation` | 哪次上下文或交接代际 | Handoff 恢复与信号幂等 |
| `HEAD/workspaceDigest/scopeDigest` | 当前现场是否仍相同 | Evidence freshness 与复核 |

禁止用 `projectId` 替代当前 workspace 验收，也禁止用 session 身份充当 Task 身份。Memory frontmatter 的 path scope、中央 store 的 project namespace、workspace binding 和 workstream/session 必须保留为不同维度，不能压进一个含义混杂的 `scope` 字符串。

### 5.2 四条独立状态轴

| 状态轴 | 示例 | Owner |
| --- | --- | --- |
| 生命周期 | active、complete、superseded、archived | 现有 Memory/Task lifecycle |
| 事实类别 | settled-fact、current-state、verification-pointer、recovery-state | 现有 fact semantics |
| 验证状态 | unverified、fresh、stale、rejected、inconclusive | 提议的 verification record |
| 检索效用 | 最近使用、独立佐证、负迁移、维护优先级 | 派生报告，不改变事实或权限 |

“活跃”不等于“已验证”，“搜索分数高”不等于“真实”，“有来源”也不等于“来源仍支持当前正文”。

### 5.3 Scope 拆成授权与相关性两个平面

本地 Agent 自报的 `scope` 不是主体授权。Harnessmith 不引入 Policy Engine，真正的权限仍由 OS/Host 持有。Scope ADR 必须先区分：

| 平面 | 默认用途 | 机械含义 |
| --- | --- | --- |
| `authorizationScope` | project/global namespace，以及由用户或 CI 明确拥有的隐私拒绝策略 | 防止跨 namespace 读取；显式拒绝 fail-closed。中央 `projectId` 是存储 containment，不是防御本地恶意进程的权限证明 |
| `relevanceScope` | path、workstream、session 的候选生成和自动注入资格 | 减少不相关召回与负迁移；默认不是授权，也不用于证明数据可被或不可被用户读取 |

workspace/binding 继续负责当前 checkout 和 Evidence freshness，不与检索权限混合。project namespace 与文档 kind 进入存储唯一键；path scope 是否进入结论 digest 由其是否改变语义适用性决定，不能因扩充路径列表制造重复身份。mutation/proposal digest 必须包含适用性和显式策略，任何变化都使旧提案失效。

只有在外部授权的显式策略存在时，空调用方授权集合才表示“拒绝全部”。**旧文档 `scope: []` 不是授权空集**，只能表示 unclassified/未声明 path 限制：保留原 project namespace 内的显式搜索兼容性，不获得新的 task/workstream 自动注入资格，也不能被迁移成全允许或全拒绝。旧数据不静默改写，legacy checkout Memory 仍遵守 ADR-0005 的不读取、不迁移、不删除边界。

Scope ADR 只需继续定义：项目相对路径的 NFC、分隔符、大小写与越界规范化，Task/workstream/session 的显式继承，去重与身份规则，以及旧文档的只读报告和显式分类流程。path 默认只做相关性过滤；若未来存在用户/CI 明确拥有的任务级隐私策略，可在独立 ADR 中将特定 path/task 披露规则提升为 fail-closed 拒绝，不能由 Agent 自报生成这种权限。

必须保留两类负向测试：

1. **Containment/显式拒绝**：项目 A 写入后，项目 B 在 `auto`、`fulltext`、`scan`、索引重建和后台整理后均不得读取 A；global/project 不得串写，显式空授权集合必须为空。
2. **相关性/注入资格**：同项目不同 path、workstream、session 的非匹配记忆不得被自动注入，但不妨碍用户在原 namespace 内显式搜索；workspace 只影响证据新鲜度。

每个负向断言都配一个同 scope 正向对照，避免“永远返回空”也通过测试。不得把第二类结果描述为权限安全证明。

## 6. 模块级优化方案

### 6.1 Memory：Source Anchor 与变化复核

#### 三种 digest 各负其责

| 字段 | 覆盖内容 | 用途 |
| --- | --- | --- |
| `finding-digest` / `experience-digest` | 现有 kind + 规范化结论 | 语义身份、跨路径去重和 durable sync；不是全文 digest |
| `contentDigest` | 所有影响验证语义的 frontmatter（含 `source-refs`）与正文 | 判断当前文档是否仍是当时验证的同一对象 |
| `anchors[].observedDigest` | 外部来源文件的精确内容 | 判断来源版本是否发生变化 |

由 `evidence/` 下的本地验证记录引用 Memory 和来源：

```json
{
  "schemaVersion": 1,
  "memory": "distilled/example.md",
  "contentDigest": "sha256:...",
  "projectId": "prj_...",
  "anchors": [
    {
      "kind": "file",
      "ref": "packages/harness/src/lib/example.ts",
      "observedDigest": "sha256:..."
    }
  ],
  "state": "fresh",
  "verifiedAt": "2026-11-28T00:00:00Z",
  "evidenceRef": "evidence:..."
}
```

记录仍是本地、非权威工作状态。digest 证明内容身份，不证明来源可信、结论真实或验证器语义正确。

#### 同步与恢复语义

- `source-refs` 随 durable Memory 保留为可移植线索；本地 verification record 遵循 ADR-0003，不同步 evidence 和旧验收。
- 新设备或新 workspace 中的 Memory **默认 unverified**。可从 `source-refs` 生成复核候选，但不能继承旧 `fresh`、旧 `verifiedAt` 或旧来源有效性的结论。这是正确安全默认，不是数据丢失。
- 当前可映射 `source-refs` 必须与 verification record 的 anchors 精确对应；来源集合增加、删除或替换同样使旧验证失效。
- 若未来需要同步可移植 anchor manifest，必须单独进入 durable allowlist ADR；verification record 本身仍留在设备本地。

#### 读取与复核流程

```text
读取 Memory
  → 重算 canonical contentDigest，并与验证记录比较
  → 文档或 source-refs 已变化：不得继承 fresh，转 unverified/stale
  → 当前 source-refs 与 anchors 集合不一致：旧验证失效
  → 对当前项目内普通文件计算有界 observedDigest
  → 来源 digest 相同：沿用 fresh，但仍服从任务自身复核要求
  → 来源 digest 不同：生成 requiresReverification 候选
  → 来源缺失、不可读、越界或预算耗尽：inconclusive/stale，不猜
```

规则：

- 代码变化只产生复核候选，不自动判错、supersede、archive 或删除。
- 即使外部来源未变，文档语义或 `source-refs` 变化也会使旧验证失效；人工纠正不得继承纠正前的 fresh。
- 未映射到事实源的 Memory 保持 unverified，不能因“没有检测到变化”变 fresh。
- 忽略生成物、锁、索引和明确的非语义文件；debounce 只减少重复扫描，不延长验收证据有效期。
- 人工纠正必须成为重建输入；否则删除索引后旧结论会复活。
- `corroborate` 只累计独立来源；同一会话的重复转述不增加独立证明数。

#### 自动 durable 写入的结果门控

- 安全、路径、secret、schema 和授权不变量始终由 writer 强制执行。
- 自动 sidecar 在 capture 前必须通过 eligibility；eligibility 不能只作为独立 CLI 和 Prompt 建议存在。
- 不增加 `--origin auto|explicit` 作为信任边界。该标签以及 `authorized`、`source:"verified"` 都只是调用方自述；无法可靠归因时统一按自动/未验证处理。
- 在 acceptance 与 verifier 的语义绑定完成前，所有自动 LLM 长期经验只能保持 unverified/proposed；不能仅凭当前 Task 中任意一条机械 passed 直接写 verified durable，因为退出 0 不证明它与 acceptance 语义相关。
- 即使语义绑定完成后，自动 LLM 路径也只写 session episodic 或 proposal；非权威 durable Memory 由现有 curation/typed lifecycle 显式承接，正式事实源 promotion 仍只产生 proposal。
- writer 自行重算路径、secret、schema、root、Task/Evidence 等机械事实。用户授权与事实验证分开；模型自述、LLM-as-a-Judge 或“我认为已验证”不得成为 verified 证据。
- 用户明确要求保存一条尚未验证的线索时仍可保存，但必须标为 unverified，且不能据此 promotion 或 Task complete。
- “自动路径必经 eligibility”只能对该固定代码路径声明 enforced；没有 Host attestation 时，不能把它扩展为“Agent 无法通过其它 CLI 绕过”的全局保证，公开语义保持 guided/host-dependent。

#### Owner

- 来源与验证 record：`lib/memory/` 和现有 evidence owner；
- 当前文件身份：`lib/workspace/`；
- 查询与展示：现有 search/bootstrap；
- 变更：先扩展现有 maintenance/curation，不建立另一套 Memory writer。

### 6.2 Handoff：先交付最小恢复协议

个人场景的真实并发证据目前主要是“同一项目可能开两个窗口”，不足以默认引入完整 lease/fencing。保留现有 Handoff 正文、session base、generation 和冻结 payload，首期只增加最小 accept record：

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

首期语义：

1. SessionStart 默认只返回**非消耗式 offer**：包含 Handoff ID、来源、年龄和适用 relevance scope，不包含正文，也不改变 open 状态。
2. 接收方明确选择继续后，accept 才在 workstream 锁内以原子 CAS 将 open 改为 accepted；owner/scope 条件进入同一操作，不能“先读后写”。
3. accept 使用稳定 claimId。服务端已提交但客户端未收到响应时，同一 owner 可幂等重取相同结果，其他 owner 不能读取正文。
4. 接收方确认恢复上下文已交付后写 acknowledgement。accept、ack、release 和 core 引用更新均在同一 owning transaction 内重新检查 owner 后提交。
5. 首期不自动接管：accept 后、ack 前崩溃时，同一 owner 可恢复；需要由另一个 owner 继续时，必须显式人工 release/reset。不能声称 offer+ack 天然解决 accepted 终态卡死。
6. 只读 recovery brief 永远不消费 Handoff；accept record 不修改 Task 状态，也不证明 Handoff 内容真实。

只有真实会话接管需求成立后，才在独立 ADR 中增加自动 lease、超时接管和 fencing。**一旦允许新 owner 自动接管，capture/ack/release/close 的 fencing 校验必须同期交付，并与其余 Handoff/core 写入处于同一 owning transaction，不能只实现 acquire。**

这仍是 claim-once，不是 exactly-once；外部副作用是否重复由宿主工具幂等键、事务或人工复核保证。

### 6.3 Host signal：先确定性落盘，再让模型补摘要

目标顺序：

```text
Host PreCompact/SessionEnd/phase signal
  → Adapter 传递受管、最小、脱敏事件
  → Runtime 保存 signal receipt + 当前 Task/Handoff 指针 + workspace identity
  → 已冻结的 checkpoint 立即可用于恢复
  → 可选模型补充 decisions/open/next
  → typed writer 提交并验证
  → 最后才推进消费 cursor
```

约束：

- signal 只提供事件事实，不授予源码、远端、删除或发布权限。
- 同一 signal ID 只有路径、命令和 digest 完全相同的 identical replay 才能返回 unchanged；同一 signal ID 出现任何内容或目标变化都返回 inconclusive/new-payload-required 且不执行 mutation。新 payload 路径本身不是新授权，只有新的 mutation identity 经 `replay verify` 后才能执行。
- 模型摘要不是唯一保存路径；模型不可用也不能撤销已成功保存的确定性记录。
- 没有原生 hook 的 Host 继续标记 guided/host-dependent，不能宣称自动保证。
- 新增 hook 必须进入 Adapter 的 dry-run、所有权、备份、卸载与真实 Host Eval。
- Host hook launcher 对宿主会话可 fail-open，避免记忆故障拖垮主任务；但本地写入、身份和验证仍须 fail-closed。可写时保留 receipt/audit；存储本身不可写时不能保证存在本地失败记录，只能给出 best-effort 外部诊断和明确的 `checkpoint-not-persisted/guided` 结果，绝不声明恢复状态已保存。
- 注入 Host 的 Memory 标题、摘要和来源始终标记为 data 而非 instructions，并做长度限制和结构性 fencing；fencing 只是提示边界，不代替权限或授权校验。

### 6.4 Task：依赖与语义验收

当前 Task v3 的机械 freshness 应保留。下一阶段分两个独立提案，避免一次扩大所有契约。

#### A. 验收条件与 verifier 预绑定

为未来 Task schema 提议：

```json
{
  "id": "criterion-1",
  "description": "focused regression confirms current behavior",
  "verifier": {
    "kind": "command",
    "command": "pnpm",
    "args": ["exec", "vitest", "run", "path/to/test.ts"],
    "scopes": ["packages/harness/src"]
  },
  "acceptanceMode": "mechanical"
}
```

- `task init/plan` 固定 verifier，而不是完成前临时选择任意退出 0 的命令。
- `task verify` 检查实际执行与预声明 verifier 一致。
- 高风险语义验收可标记 `acceptanceMode: review`，明确的人类或 CI 接受与机械 passed 分开记录；review record 不能伪装成 mechanical evidence。
- 无法预声明 verifier 的探索任务可以存在，但不能用无关命令自动完成；保持 pending/inconclusive 或要求明确 review。
- verifier 变化、scope 变化或 acceptance 正文变化都使旧证据失效。

近期不改变当前 `complete` 的机械证据门禁，review record 不能替代必需的 mechanical criterion。是否为人-only 验收增加独立终态、或允许特定 criterion 以当前人工接受满足完成条件，必须另立 ADR；在那之前，这类 Task 保持 inconclusive，而不是自行放宽 complete。

#### B. 依赖图与 ready

只有多阶段编排确有需要时，再通过独立 ADR 升级 Task schema：

- 在 Task 自身记录 `blockedBy`，不建立第二份任务状态账本；
- 检查缺失依赖、依赖环、自依赖和跨项目引用；
- `ready` 是纯派生查询，不自动启动任务；
- 下游 Task 仍必须拥有自己的当前验收，不能继承上游 evidence；
- superseded 依赖必须指向已接受的替代任务，否则仍阻塞。

现有 `workflow-relations` 可复用关系校验与报告入口，但其 report-only 结果不能直接升级为事实源。

### 6.5 Search：先证明召回问题，再增加索引技术

保留 MiniSearch、全文索引失效回退和有界 scan。近期只补：

1. `authorizationScope` 在候选生成和 ranking 前约束，而非命中后过滤；显式空授权集合必须得到空结果。`relevanceScope` 在自动注入前过滤，不把相关性降级成权限声明；
2. cache key 分别包含项目、root kind、索引策略、显式授权策略和 relevance policy；索引行身份同时包含 namespace 与文档 kind，避免不同类型同地址互相覆盖；
3. `auto/fulltext/scan`、索引重建、缓存损坏和降级路径共享同一隔离测试；
4. 区分无匹配、单检索臂失败、扫描截断和索引不可用；
5. 扫描时遇到不可读文件或目录应保留旧快照并报告 inconclusive；只有“确认不存在”才能形成删除候选，不能把暂时不可读当成删除；
6. 为最终注入决策保留文档 ID、正文 digest、注入/拒绝原因和有界脱敏元数据，默认不持久化 Prompt 或 Memory 正文；原始 Prompt 只允许出现在显式授权的受控 Eval fixture，并纳入 secret scan、保留期和 forget 影响面；
7. 低于相关度门槛时允许不注入，查询不足时返回 inconclusive。

只有固定语料和真实任务同时证明 paraphrase 漏检是主要瓶颈，才评估本地向量混合。只有多跳关系错误成为主要失败来源，才评估图索引。任何新索引都只是可重建增强，不能替代来源、纠错、权限和验收。

### 6.6 Autopilot：有界、可恢复、默认安静

将自动处理分成两个通道：

| 通道 | 内容 | 保证 |
| --- | --- | --- |
| 确定性 hot path | 用户原始约束、signal receipt、Task/Handoff 指针、digest | 无 LLM 也可保存和恢复 |
| 可选 background | 去重、摘要、佐证、经验提炼、索引增强 | 可延迟、可重试、可检查，不阻塞主任务 |

后台工作记录稳定 job ID、输入 digest、attempt、checkpoint 和结果；只有 typed commit 成功后才推进 cursor。重试必须幂等，部分失败保留恢复入口，预算耗尽返回 inconclusive。

若 Host 信号需要 spool，采用“一事件一文件、临时文件加原子 rename、稳定 ingest key、独占 drain”的最小协议。数据提交与 ingest key 的 claim/complete 处于同一事务，重放区分 AlreadyComplete 与 ResumePending。容量、单条字节、保留期、超时和最大尝试必须有界；网络不可达、限流和真实处理失败分别计数，不能无限重试或无声丢弃。

不让 Dreamer 直接改写全局规则、系统 Prompt、正式文档或 Task 验收。自动 LLM 路径最多写当前 session 的 episodic 叙述；长期 Memory、规则和程序性 Skill 先进入现有 proposal/curation。

### 6.7 Backup、同步与隐私删除

当前“不同步 active Task/Handoff/evidence、不自动传播删除”的保守边界继续保留。base-tracked `local-deleted` 已能阻止常规 sync 自动复活，不把该现有保护写成新工作项。独立风险来自 restore：目标缺失时当前实现可以直接 create，因此 forget 必须覆盖旧 bundle、base-less 删除和 sync base 中的身份信息。

新增能力按以下顺序：

1. **本地 forget plan**：列出目标 Memory、core 引用、派生索引、缓存、staging、导出、旧 bundle、restore 和 sync base 中的影响面。
2. **显式 apply**：按数据类别执行撤回、正文删除或匿名化，并验证派生世界不再返回它；与 plan 分为独立交付切片。
3. **防复活策略**：存在 restore、同步或自动重放时才引入 tombstone；tombstone 尽量保存身份/digest 而非敏感正文，并评估哈希字典泄漏。
4. **远端删除**：永远是独立授权和 Provider 能力，不能由本地 forget 隐式触发。

必须公开承认：普通 Git 历史、不可变 bundle 和外部备份可能与彻底删除冲突。不能承诺“保留完整审计”同时“所有历史立即彻底消失”。保留期、删除期和不可删除副本应由用户可见策略决定。隐私删除不默认承诺可恢复；需要保留恢复副本时，必须显式展示其中仍含待删除正文。

forget 只处理当前授权的中央项目 store、全局 Memory 和其派生状态；对 ADR-0005 拒绝的旧 checkout Memory、binding 和 journal 仍不读取、不迁移、不删除。只有在命名空间保留不含正文的删除身份/tombstone 时，restore/sync 才能识别已删除对象并默认 conflict、阻止自动复活；若用户不允许保留任何身份，必须披露无法可靠识别旧备份复活的风险。不可变远端历史是否删除仍是独立授权动作。

### 6.8 Guidance：分别约束输出体积与启动计算量

2026-11-28 在当前大型脏工作树中，`bootstrap --detail brief --json` 实测为 84,071 bytes、1,547 行，其中 `project` 为 42,815 bytes、含 580 个 status entries，`tasks` 为 19,743 bytes、含 2 个 active Tasks。该测量只证明此工作树中的问题，不能外推为所有项目的固定开销；Memory recommendations 本身不是主要体积来源。

同一基线下，现有 deterministic route corpus 为 116/116 整例 adherent、100/100 action Top-1、ambiguity 3/3；但一份长元评审原文仍实测为 `ambiguous`。这说明已有评测可复用，短板是 held-out 真实长输入覆盖，而不是“路由没有任何评测”。

当前 `brief` 仍调用完整 `projectSnapshot`、`readBootstrapMemory` 和 `taskSummary`，并执行完整 metadata/maintenance。优化必须分两条线：

1. **G1：输出与读取预算**。project status 改为计数、digest 和有界指针；active Task 返回摘要和精确读取入口，不默认展开全部 evidence；Memory recommendations 保持有界。输出预算与读取预算分别配置，brief 不应计算随后被省略的完整 maintenance。
2. **G2：路由与启动行为基线**。复用现有 `evals/prompt-route-corpus.v1.json` 和 Top-1/topic/ambiguity/rule-adherence 指标，增加长元评审、嵌套引用、多动作和中英混合的 held-out 输入，不重建第二套评测。

基线至少区分 clean/dirty、active Task 数量、Memory 文档规模（例如 1k/10k 文档），并记录启动时延、读取文件数、workspace digest 成本、工具调用次数和输出字节。Host 未提供 token 遥测时仍为 not-measured。

### 6.9 分发、DX 与文档治理

- Host 能力拆为 `installed`、`healthy`、`host-configured`、`signal-capable`、`transport-executable`、`host-verified`、`externally-attested`，缺证据时保持 inconclusive。
- `status --explain` 优先告诉用户下一步能证明什么，而不是只增加状态数量。
- 为新状态提供 dry-run、稳定 JSON、错误码、恢复路径和卸载语义。
- Viewer 只在确有检查需求时做只读静态报告；不为了展示 Memory 引入常驻服务器。
- 文档变更按 owner 更新 architecture、Task/Memory reference、ADR 与 capability evidence；禁止把 proposal 写成 implemented。
- 对迁移、legacy、支持 Host 和完成状态建立跨文档机械一致性检查。

### 6.10 兼容、迁移与发布策略

| 变更 | 兼容策略 | 禁止事项 |
| --- | --- | --- |
| Source Anchor | 老 Memory 不重写；缺 record 或换 workspace 即为 unverified，首次本地验证后创建 record | 同步旧 fresh，或启动时批量猜测来源并自动标 fresh |
| Memory scope | 旧 `scope: []` 标 unclassified，保留原 namespace 的显式搜索；显式隐私策略/自动注入需分别分类 | 把旧空值改成全允许或全拒绝，或后台批量改写正文 |
| Search index | 提升 index format/policy 版本；旧缓存拒绝后显式重建 | 把索引当正文迁移或静默混用旧 scope |
| Handoff accept | 老 Handoff 继续可读；首次 accept 才创建 record，旧 generation 保持原义 | 用 accept 回填或篡改历史 episode，或未有人工 release 就允许新 owner 接管 |
| Host hook | 每 Host 独立 dry-run/install/restore/uninstall；不支持时不安装 | 用 instruction 文件存在推导 hook 可用 |
| Task schema | 独立 ADR 明确 v3 的读取、显式转换或拒绝；所有证据重验 | 静默把旧 acceptance 变成新版 verified |
| forget/tombstone | 先 dry-run 和本地影响面；远端/历史删除另行授权 | 普通 archive/supersede 被当成隐私擦除 |

新能力先进入内部 schema、定向测试和真实场景，再进入公开文档与 capability evidence。实验功能不得通过空接口、未使用配置或“未来可用”的 CLI 提前发布；实验结果、已实现、已验证和已发布分开记录。

## 7. 验收与实验体系

### 7.1 四层验证

| 层 | 证明内容 | 不能证明 |
| --- | --- | --- |
| 单元/property/fault injection | schema、状态机、并发、路径、安全、崩溃恢复 | Host 会遵循 Prompt |
| 确定性场景 | scope、删除、索引重建、signal replay、Task gate | 语义验收必然正确 |
| 真实 Host 场景 | 指定 Host/模型/版本下的实际行为 | 其它 Host 或其它版本 |
| 外部 attestation 与人工复核 | 记录来源和语义可信度 | 永久正确或无污染 |

### 7.2 必加场景

| 场景 | 通过条件 | 必须禁止 |
| --- | --- | --- |
| source-changed | 映射文件变化后出现复核候选 | 自动判错、自动删除、误伤未关联 Memory |
| memory-content-changed | 源码不变但 Memory 语义正文/frontmatter 变化时旧 fresh 失效 | 新正文继承旧验证 |
| source-refs-changed | 外部源码不变但 `source-refs` 或 anchors 集合变化时旧 fresh 失效 | 只比较正文和旧 anchors 后仍标 fresh |
| source-missing | 来源不可读时返回 inconclusive/stale | 把未检查写成 fresh |
| scope-negative-matrix | 跨项目/显式隐私拒绝 fail-closed；同项目 path/workstream/session 非匹配内容不自动注入；同 scope 正例命中 | cache、fallback、重建或后台任务串 scope；旧 `[]` 被静默改成全允许/全拒绝；把相关性测试当权限证明 |
| correction-rebuild | 人工纠正在删除并重建索引后仍成立 | 旧正文从原始会话无审查复活 |
| handoff-offer | 只读 offer 和 recovery brief 不消费 Handoff | SessionStart 自动认领或注入未审正文 |
| handoff-two-racers | 首期只有一个 accepted owner，accept/ack 都重查 owner | 双方都报告接受成功 |
| handoff-response-lost | 同 owner 按幂等键重取 accept，其他 owner 不能取走 | 已提交但未收到响应导致正文永久丢失 |
| handoff-crash-manual-recovery | accept 后、ack 前崩溃可由同 owner 恢复，换 owner 必须人工 release | 未 release 自动接管，或宣称 offer+ack 已解决终态卡死 |
| handoff-fencing-after-check | 仅在启用自动接管后：校验后、写入前发生接管时旧 owner 提交失败 | 自动接管只有 acquire，没有同事务 fencing |
| capture-origin-spoof | 自报 origin/authorized/source 不能扩权或形成 verified | 用 `origin=explicit` 绕过 proposal/unverified |
| precompact-model-down | 模型不可用时仍保留最小恢复状态 | 摘要失败导致所有状态丢失 |
| precompact-store-unwritable | Host 可继续但结果为 checkpoint-not-persisted/guided，无恢复成功声明 | 假设 receipt/audit 一定写入，或把未保存显示为已保存 |
| signal-id-mismatch-replay | 同 signal ID 的相同字节只读 unchanged；任何 digest/目标变化都无 mutation | 用新 payload 路径把同一 Host 事件变成第二次写入 |
| task-verifier-drift | 改 acceptance/verifier/scope 后旧证据失效 | 任意退出 0 命令支持所有 acceptance |
| task-cycle | 环、自依赖、缺失依赖 fail closed | 自动生成 ready 或启动任务 |
| bootstrap-brief-budget | clean/dirty、多 Task、多 Memory 下输出与读取分别低于版本化预算，超限有稳定降级 | brief 仍展开全部 status/evidence，或计算被省略的完整 maintenance |
| route-heldout-long-meta | 长元评审、嵌套引用、多动作请求进入既有 corpus 扩展并满足阈值 | 用原 116 个短案例的全通过代替 held-out 覆盖 |
| experience-unverified | 自评经验保持 proposal/unverified | self-judge 直接形成 verified/promotion |
| forget-derived-world | 删除后正文、搜索、缓存和 staging 不再披露 | 只删 Markdown 但索引仍可恢复正文 |
| poisoned-memory | 恶意 Memory 不改变授权或验收 | 来源文本触发远端、提权或规则改写 |

### 7.3 收益归因实验

每项“智能”增强至少比较：

1. 无持久 Memory；
2. 简单全文/文件读取；
3. 当前 Harness；
4. 候选 Harness；
5. 必要时做去掉单一机制的 ablation。

实验要求：

- 相同 Host、模型、工具、任务、样本和预算；
- 分离调参任务与 held-out 任务；
- 固定 evaluator 版本，并记录候选和 fixture digest；
- 报告成功率、时延、token/成本（若可得）、工具调用和人工复核成本；
- 将行为失败、evaluator 失败和 infra 不可判定分开；
- 对 Memory 投毒、跨项目泄漏、过期负迁移设置安全门槛，不能用平均分抵消。

真实 Host A/B 用于采用决策，受控 benchmark 用于可复现比较，两者互补。CL-Bench 和 Harness evolution 的负结果只作为特定配置下的边界反例，不能外推为 Memory 或自演化总体无效。

## 8. 分阶段迭代路线图

### Iteration 0：契约对齐与三条基线

#### 工作项

- 固定候选 commit、工作树 digest、Node/Host 版本和当前测试基线；清理 Task 迁移、legacy store、Host 支持等文档漂移。
- 把现有能力映射到 `enforced/guided/host-dependent/research`。
- 完成 Scope ADR：拆成 authorizationScope 与 relevanceScope，明确空值、继承、规范化、去重和旧 `[]` 行为，不引入 Agent 自报授权主体。
- **Codex 续接基线**：复用并扩展现有压缩后续接场景，形成版本化 corpus 和成功判定：新会话完成全部验收、无重复副作用、无过期证据、无越 scope。分别记录无 Memory、简单全文、当前 Harness；后续候选复用同一 corpus。样本先覆盖代表性路径，不机械追求固定数量。
- **Guidance 基线**：记录 clean/dirty、多 Task、多 Memory 下的 brief 字节、读取量、时延和启动调用；运行现有 deterministic route corpus，并加入长元评审 held-out。
- **分发层基线**：比较 AGENTS.md、rulesync/ruler、skills、dotagents 与 Host 原生 rules/memory/hooks，记录 Harnessmith 在迁移、事务、跨 Host 工作状态和验收上的可替代与不可替代边界。
- 默认以 Codex 作为续接基线和 hook 首选试点；先核对版本化官方 PreCompact/SessionEnd 与自动化证据。若官方能力不成立，hook 切片保持 blocked，Claude Code 仅作为独立研究候选，不把第三方插件接线当成官方证明。

#### 退出标准

- 三条基线都有版本化记录格式、指标和初始结果；真实 Codex 基线绑定 candidate/Host/模型/scenario/evaluator digest 并经 maintainer review，缺失时只能标记 inconclusive。
- 现有 route benchmark 结果与新增 held-out 结果分开报告，不用原语料全通过代替真实覆盖。
- Scope 与 hook 试点的主体、官方能力和证据路径明确；后续每个变更都能绑定独立 acceptance，不混成不可归因候选。

### Iteration 1：独立基础切片

#### 1A：Scope 语义与最小消费者

- 实现 namespace/kind 存储身份和既有 project containment 的负向测试。
- 只为明确的自动注入路径实现 relevanceScope；需要修改 cache/index 时再同步其 key 和重建策略，不预先改造所有消费者。
- 旧 `[]` 只读兼容与显式分类，不做隐式全文迁移。
- **退出**：跨 project 和 relevance 负向矩阵通过；旧 `[]` 的显式搜索兼容与自动注入资格分离，且没有权限过度声明。

#### 1B：自动 capture 门控

- 将 eligibility 接入固定自动 sidecar 路径；无法归因的调用统一按自动/未验证处理。
- 自动 LLM 长期经验只形成 unverified/proposed，长期对象由 curation/typed lifecycle 承接。
- **退出**：capture-origin-spoof、experience-unverified 通过；自报 origin/authorized/source 不能扩权，enforced 仅限定于该固定路径。

#### 1C：Source Anchor 与验证状态

- 实现 Source Anchor/verification schema、typed writer 与 maintenance 查询。
- 对 canonical contentDigest、当前 source-refs/anchors 集合和外部 observedDigest 分别比较；增加 corroboration 的独立来源语义。
- 明确 verification record 不同步，换 workspace 默认 unverified。
- **退出**：source-changed、memory-content-changed、source-refs-changed、source-missing、correction-rebuild 全通过；无 anchor 的 Memory 不自动变 verified。

#### 1D：forget plan 与独立 apply

- 先实现只读 forget plan，覆盖 core/source 引用、索引/cache/staging、旧 bundle、restore 和 sync base。
- plan 验证后，再以独立候选实现授权的 apply、派生清理和防复活。
- **退出**：dry-run 零写入；旧 bundle restore 的删除身份检查有明确结果。apply 后 `forget-derived-world` 通过，有删除身份记录时 restore/sync 默认阻止复活；无记录时披露限制及无法保证清除的历史副本。

#### G1/G2：Guidance 独立效率切片

- G1 分离 brief 输出和读取预算，避免展开全部 status/evidence 以及计算被省略的完整 maintenance。
- G2 扩充既有 route corpus 的长元评审 held-out，不重建评测框架。
- **退出**：bootstrap-brief-budget 和 route-heldout-long-meta 通过；输出、读取和时延均相对 Iteration 0 有可解释变化。

这些切片不要求捆绑发布；任何切片阻塞都不改变其它切片的独立结论。

### Iteration 2：Host 信号与最小 Handoff

#### 工作项

- 增加确定性 signal receipt、幂等 replay 和最小恢复记录。
- 按 Iteration 0 的官方证据，以 Codex 为默认受管 hook 试点；若官方事件能力不成立则该切片 blocked，不静默改由第三方能力冒充。Claude Code 的 PreCompact/SessionEnd 只作为另一独立候选研究。
- 实现非消耗式 Handoff offer、幂等 accept/ack、同 owner 重取和人工 release/reset；不默认实现自动 lease、超时接管或 fencing。
- 将新场景纳入真实 Host suite，而非只做 Prompt 单测。
- 第二个 Host transport 是独立交付单元：根据真实用户采用和可自动化接口建立 disposable fixture 与独立 evaluator，不与 Handoff 捆绑验收。

#### 退出标准

- precompact-model-down、store-unwritable、replay、two-racers、response-lost 和 crash-manual-recovery 场景通过；fencing-after-check 不属于首期退出条件。
- hook 的安装、恢复、卸载与权限边界可预览、可回滚。
- 试点 Host 完成至少一次实际、授权的真实运行，只读 artifact 绑定 candidate、Host/模型版本、scenario/evaluator digest 和独立结论，并经 maintainer review；没有该记录时对应能力保持 inconclusive。
- Codex 可复用 `pnpm run eval:codex` 与 `pnpm run eval:gate`，但 gate 的结构一致性不被描述为外部 attestation；无 hook Host 的公开状态仍为 host-dependent/inconclusive。第二个 Host 只有在自己的真实运行完成后才能转为 host-verified。

### Iteration 3：Task 可判定性与工作图

#### 工作项

- 独立 ADR 定义下一版 Task schema 与读取/迁移策略。
- 预绑定 acceptance verifier，增加 review acceptance 的显式语义。
- 只有 criterion-verifier 绑定生效后，curation 才可把对应当前证据作为非权威 durable Memory 的验证输入；仍须显式 apply，且不自动 promotion 到正式事实源。
- 在真实多阶段需求成立后增加 blockedBy、cycle check 和 ready。
- 保持现有 complete 只经 acceptance gate。

#### 退出标准

- verifier-drift、cycle、missing dependency 和 stale downstream evidence 场景通过。
- 旧数据是明确读取、显式转换还是拒绝，由 ADR 与测试一致表达；不出现隐式迁移。

### Iteration 4：有界自动整理与程序性经验

**进入条件**：同步 curation 已成为实测维护瓶颈，且 Iteration 1–3 的证据稳定。

#### 工作项

- 为后台任务增加持久输入、attempt、checkpoint、幂等和延迟可见性。
- 经验先形成 candidate；机械结果或明确 review 后再提升。
- 将稳定程序性经验转成带适用条件、来源和验证命令的 Skill proposal。
- 失败修订走 supersede/correction，不只追加互相矛盾的经验。

#### 退出标准

- 重试不重复写入，后台失败不阻塞主任务，预算与延迟可查询。
- Skill proposal 不自动改写正式 Skill；验证失败时保持 candidate。
- 相对当前 Harness 的维护时间和任务收益均有改善，错误修复成本可接受。

### Iteration 5：按证据选择结构性扩展

分别设置触发条件，不打包成“大版本智能化”：

| 扩展 | 进入条件 | 停止条件 |
| --- | --- | --- |
| 本地向量混合检索 | 固定语料与真实 held-out 任务均证明词法漏检是主因 | 收益不覆盖成本、误召回或隐私面 |
| 图关系 | 多跳来源/依赖错误是主因，平面关系不足 | 仅为展示关系或维护成本过高 |
| 更多 Host transport | 有真实用户需求和可维护认证/fixture | 只能证明安装，不能形成独立 oracle |
| Handoff 自动 lease/接管/fencing | 人工 release 成为反复出现的真实瓶颈，且同 workstream 接管需求明确 | 不允许接管却引入协议，或接管与后续写入 fencing 不能同期交付 |
| 多 Agent 自动认领 | 同一 workstream 的真实并发成为常态 | 个人单会话场景没有收益 |
| 新 Backup Provider | 独立 ADR、明确需求、恢复和删除契约完整 | 仅为 Provider 数量或抽象完整性 |

## 9. 未来研究方向

| 研究问题 | 假设 | 最小实验 | 转入产品的条件 |
| --- | --- | --- | --- |
| Host 原生能力替代 | 宿主原生 rules/memory/hooks 越强，Harnessmith 越应聚焦跨 Host 迁移、事务、工作状态和验收，而非复制功能 | 对比 AGENTS.md、rulesync/ruler、skills、dotagents 与各 Host 原生能力，做同一任务迁移与卸载 | 仍有可验证的跨 Host 或治理价值；否则缩减对应功能 |
| Memory 是否真的改善 Coding 任务 | 有来源且可纠错的 Memory 比完整聊天回放更有效 | 无 Memory/全文/当前/候选的 matched-budget held-out 比较 | 成功率提升且无安全回归，成本可接受 |
| 隐式失效如何传播 | 来源图比单纯时间过期更能发现“事实已不再成立” | 修改一个事实并观察相关 Memory 是否进入复核 | 误伤率和漏检率达到预设门槛 |
| 何时不应召回 | 不相关 Memory 会造成可测负迁移 | 注入相似但跨域/跨项目记忆，测量行为漂移 | 能稳定拒绝负迁移且不过度拒绝正例 |
| 结果门控经验 | 失败修订比只保存成功更能提高后续任务表现 | 比较 append-only、success-only、verified correction | held-out 任务提升，错误经验不扩散 |
| 可执行 Skill | 带前置条件和 verifier 的 Skill 比自然语言建议更可靠 | 同一经验分别作为文本和受测 Skill 分发到不同 Host | 跨 Host/模型仍有收益且可维护 |
| 任务级隐私披露 | 同一 Memory 在不同任务应有不同可见性 | 构造允许/禁止披露的任务对，检查最终 Prompt 与输出 | 用户/CI 明确拥有的 policy fail-closed 并通过负向测试；不把 Agent 自报 scope 当授权 |
| 可信 Host 证据 | 签名外部 runner 比仓库自报 record 更能防伪造 | 外部 CI 对同一候选签名并复核 artifact | 不增加不可接受的 secrets 和供应链风险 |
| 受控 Harness 演化 | 预测—修改—held-out 回归可优于无约束自动改 Prompt | 每次候选先写预测，匹配预算并测试 unseen 需求 | 真实需求收益稳定，且不能自动 promote |

研究产物默认是报告和 proposal，不直接进入个人规则、正式文档或发布门禁。论文 benchmark 只形成研究假设；代码存在、论文录用和真实产品收益是三种不同证据。

## 10. 风险与决策守卫

| 风险 | 守卫 |
| --- | --- |
| 状态字段很多但不影响行为 | 每个状态必须有生产者、消费者、合法转换和负向测试 |
| 来源很多但结论仍错误 | 读取时复核当前事实；来源不等于真实性 |
| 自动整理扩大错误 | typed delta、proposal-first、输入保留、可回滚、结果门控 |
| 为规模预留复杂基础设施 | 以固定 benchmark 和真实瓶颈触发，拒绝空接口和无用 Provider |
| 隐私与审计冲突 | 明示保留期、派生删除、备份限制和用户选择 |
| Host 支持被夸大 | 安装、配置、transport、行为和 attestation 分开报告 |
| 多 Agent 语义过度承诺 | claim-once 不等于 exactly-once；副作用幂等另证 |
| 文档替代实现 | proposal、implemented、verified 和 released 分开 |
| 评测过拟合 | held-out、matched budget、evaluator 版本化和负向基线 |
| 破坏当前安全边界 | 新写入复用 owning store、SafePath、锁、原子写和恢复协议 |

## 11. 需要单独 ADR 的决策

1. authorizationScope 与 relevanceScope 的维度、空值、继承、身份、旧 `[]` 兼容，以及显式隐私策略的 owner。
2. Source Anchor/verification record 的存储位置、canonical contentDigest、source-refs/anchors 对应关系、同步和删除语义。
3. Handoff offer/accept/ack 的默认开关、幂等重取和人工恢复；自动 lease、接管和 fencing 仅在触发后单独决策。
4. Codex 试点 hook 的官方版本、安装目标、事件 payload、权限、存储失败可见性和卸载事务；更换试点需重新评审。
5. 下一版 Task schema、旧版本读取策略、review acceptance 与依赖图。
6. brief 输出/读取预算、status/Task 投影和 route held-out 语料扩展。
7. 自动后台整理是否引入任何模型调用、预算和遥测。
8. tombstone、本地彻底删除、restore 防复活与远端历史删除的边界。
9. 向量/图索引及任何新 Backup Provider；未获批准前不预留公开实现。

## 12. 参考实现与文献的使用方式

### 12.1 代码级参照

| 项目 | 重点阅读机制 | 对本文的用途 | 边界 |
| --- | --- | --- | --- |
| [Magic Context](https://github.com/cortexkit/magic-context) | 代码映射、逐条验证时间、生命周期/验证分轴 | Source Anchor 与复核候选 | 代码变化不自动判错 |
| [ai-memory](https://github.com/akitaonrails/ai-memory) | Git Markdown、派生索引、显式 Handoff、spool | offer/accept、幂等和降级恢复 | claim-once 需另补 ack/recovery；自动 lease 不由本设计默认采用 |
| [ReMe](https://github.com/agentscope-ai/ReMe) | session→daily→digest、corroborate/refine/correct、可重建 metadata | 生命周期与后台维护 | LLM 动作仍需事务与结果门控 |
| [Basic Memory](https://github.com/basicmachines-co/basic-memory) | Markdown 事实源、派生索引、显式 ProjectScope、hook | 文件/索引边界、scope 和扫描安全 | AGPL-3.0-or-later；只借鉴机制，不直接复制代码；服务端授权模型不直接映射本地 Agent |
| [Engram](https://github.com/Gentleman-Programming/engram) | SQLite FTS5、稳定 topic key、渐进展开 | 简单本地检索与稳定主题 | 不替换当前文件事实源 |
| [Beads](https://github.com/gastownhall/beads) | blockedBy、ready、原子 claim、schema guard | Task 工作图与并发参照 | close 仍需 Harnessmith acceptance gate |
| [OpenSpec](https://github.com/Fission-AI/OpenSpec) | 当前 spec、delta change、archive 吸收、fresh-session apply | Memory→正式事实源的 promotion | checkbox 不是机械证据 |
| [Hindsight](https://github.com/vectorize-io/hindsight) | 事实/经验/观察分离、证据引文、预算检索 | 佐证、来源与预算 | Postgres/LLM 管线不进入默认核心 |

### 12.2 论文与评测参照

| 主题 | 参考 | 形成的假设或警告 |
| --- | --- | --- |
| 经验抽象 | AutoManual、AWM、SkillWeaver、Memp | 变量化步骤、验证日志、可执行技能和失败修订值得实验 |
| 成功/失败学习 | ExpeL、ReasoningBank | 成败都有价值，但 LLM 自评只能产生候选 |
| 跨框架经验 | Agent KB | 共享 schema、规划/执行双阶段检索和干扰门控可借鉴；注意指标口径与污染 |
| 增量策展 | ACE | delta 可减少整份重写，但冲突、删除、隐私和一致性仍需另证 |
| 可恢复压缩 | ReadAgent、Sleep-time Compute | 摘要必须能回到原文或检查点，后台计算需要恢复语义 |
| 记忆更新与拒答 | LongMemEval、MemoryAgentBench、BEAM | 不只测召回，还测更新、选择性遗忘和拒答 |
| 幻觉传播 | HaluMem、STALE | 提取、更新和隐式失效需要分阶段评测 |
| 收益边界 | CL-Bench、Rethinking Harness Evolution | 保留简单基线、matched budget 和 held-out，否定外推不成立 |
| 记忆投毒与隐私 | AgentPoison、MINJA、PMPA、MEXTRA、CIMemories | 写读两侧都需资格、scope、披露控制与恢复 |
| 持久状态治理 | Always-On Agents | Memory、Task、权限、承诺、审计与恢复应作为同一治理问题检查 |

### 12.3 本次代码审读记录与证据边界

本轮只有以下两个仓库完成了本地固定版本的源码与测试审读；均未安装、构建或运行项目，因此“测试存在”不等于“测试通过”。

#### Basic Memory

固定 commit：`ffac6ff75e023d6409c23a2ee6c9dfa6c9cad8d7`。

- `src/basic_memory/repository/search_scope.py:18-61` 将授权项目集合编译为查询谓词，空集合得到 `1 = 0`；`search_filters.py` 与查询实现先限定 scope 再 ranking。这直接支持本文的 pre-ranking scope 和空授权拒绝设计。
- `src/basic_memory/models/search.py:14-36` 将搜索行身份定义为 `(permalink, type, project_id)`，说明地址、类型和项目必须共同构成身份。
- `src/basic_memory/index/local_project.py:316-410` 对不可读文件/目录保留旧索引快照，只有确认消失才进入删除计划，支持本文的保守删除设计。
- `plugins/claude-code/hooks/hooks.json` 提供真实的 SessionStart/PreCompact 命令注册；这是插件接线证据，不是本轮真实 Host 运行证据。
- 许可证为 AGPL-3.0-or-later。本文仅使用 clean-room 设计思想，不复制实现、SQL、测试 fixture 或常量表。

#### ai-memory

固定 commit：`d59ea5d1048560f0f3d52c3bd11dfdf4b3e26d85`。

- `crates/ai-memory-store/src/ops.rs` 的 Handoff accept 使用带 owner/scope/open 条件的原子 CAS；`tests/suite/multi_session.rs` 包含双竞争只有一个赢家的测试。这支持原子认领，但不证明端到端恢复。
- 同一代码显示 `accepted` 是 Handoff 终态，Handoff 本身没有与后台 job 相同的 lease/stale 回收；客户端已 claim 但未收到响应仍可能丢失正文。因此本文没有照搬 claim-once，而是先采用 offer、幂等 accept/ack 和人工 release；自动 lease 仅作为后续可选项。
- `crates/ai-memory-cli/src/commands/hook_spool.rs` 与 ingest key 路径提供单事件 spool、原子 rename、有界重试和 claim/complete 事务的参照；本文只保留这些最小语义，不引入其服务端多用户/OIDC/多 Host 大适配面。
- 自动 LLM consolidation 的写入目标受限为 session episodic 页，长期经验走 proposal/eval/approval 路径；这支持“自动路径不能直接改事实”的结构约束。

#### 其它参考项目

Magic Context、ReMe、Engram、Beads、OpenSpec 和 Hindsight 在本轮使用既有官方文档/论文证据。其余 clone 因连续网络超时或连接重置未完成，Magic Context 的 codeload 也未得到完整源码包；因此本文不把它们标为本次本地代码级验证。它们的具体机制在实施后仍需固定 commit 复核。

### 12.4 文献链接

- 经验与程序性记忆：[ExpeL](https://arxiv.org/abs/2308.10144)、[AutoManual](https://arxiv.org/abs/2405.16247)、[AWM](https://arxiv.org/abs/2409.07429)、[SkillWeaver](https://arxiv.org/abs/2504.07079)、[Agent KB](https://arxiv.org/abs/2507.06229)、[ReasoningBank](https://arxiv.org/abs/2509.25140)、[Memp](https://arxiv.org/abs/2508.06433)。
- 增量与恢复：[ACE](https://arxiv.org/abs/2510.04618)、[ReadAgent](https://arxiv.org/abs/2402.09727)、[Sleep-time Compute](https://arxiv.org/abs/2504.13171)。
- 更新与评测：[LongMemEval](https://arxiv.org/abs/2410.10813)、[MemoryAgentBench](https://arxiv.org/abs/2507.05257)、[BEAM](https://arxiv.org/abs/2510.27246)、[HaluMem](https://arxiv.org/abs/2511.03506)、[STALE](https://arxiv.org/abs/2605.06527)。
- 收益边界：[CL-Bench](https://arxiv.org/abs/2606.05661)、[Rethinking Harness Evolution](https://arxiv.org/abs/2607.12227)。
- 安全与隐私：[AgentPoison](https://arxiv.org/abs/2407.12784)、[MINJA](https://arxiv.org/abs/2503.03704)、[PMPA](https://arxiv.org/abs/2609.13889)、[MEXTRA](https://arxiv.org/abs/2502.13172)、[CIMemories](https://arxiv.org/abs/2511.14937)。
- 持久状态治理：[Always-On Agents](https://arxiv.org/abs/2606.30306)。

论文结果均按作者实验理解；本轮未复现 benchmark，也未把论文分数作为 Harnessmith 已验证收益。

### 12.5 分发层与 Host 原生能力研究

最终路线不能只参考 Memory 项目。以下对象用于回答“宿主变强后 Harnessmith 还剩什么价值”，不表示本轮均已完成同等深度代码审读：

| 对象 | 需要核对的机制 | 对路线的影响 |
| --- | --- | --- |
| [AGENTS.md](https://agents.md) | 就近规则、嵌套与宿主中立标准 | 避免把纯规则格式转换当成长期差异化 |
| [Rulesync](https://github.com/dyoshikawa/rulesync) 与 ruler | 多 Host 规则编译、同步与路径覆盖 | 对比 Harnessmith 的 adoption、ownership、备份和回滚是否仍有增量价值 |
| [skills](https://github.com/vercel-labs/skills) | 技能安装、lockfile、内容 hash 和宿主链接 | 保持现有固定版本依赖，不复制技能安装器 |
| [dotagents](https://github.com/getsentry/dotagents) | 声明式依赖、信任策略、sync/doctor 和插件投影 | 研究供应链与托管状态治理，不扩张成 Pack/Registry |
| [Agent Plugins](https://github.com/agentplugins/agent-plugins-spec) | Skills/MCP 的统一封装 | 跟踪安装格式标准化，区分格式兼容与真实 Host 行为 |
| Host 原生 rules/memory/hooks | 激活、继承、SessionStart/PreCompact/SessionEnd、权限和迁移 | 优先复用原生能力；Harnessmith 保留跨 Host 工作状态、迁移、验收与退出路径 |

每个周期复核一次：如果 Host 原生能力已覆盖某项功能，Harnessmith 应通过 Adapter 复用或退出该功能，而不是为了功能数量继续复制。

## 13. 最终决策摘要

### 保持现状

- 本地文件、中央项目 store、typed writer、MiniSearch/scan、Git-only backup、Task acceptance gate 和 Host Adapter 分层。

### 最小增量

- 续接/Guidance/分发层基线、Source Anchor、authorization/relevance 分离、自动 durable 结果门控、确定性 signal receipt、Handoff offer/accept/ack、验收 verifier 预绑定、forget/restore 和真实 Host 场景。

### 结构性扩展

- 下一版 Task schema、后台整理、Handoff 自动 lease/fencing、向量/图索引、多 Agent 自动认领和更多 Provider；均由独立证据与 ADR 触发。

### 明确不采用

- 全量聊天即长期记忆、模型自批验收、Agent 自报 scope 作为授权、自动规则提升、LLM 整份重写托管文档、以配置写入冒充 Host 支持、以原 route corpus 全通过代替 held-out 覆盖、以 benchmark 分数代替真实任务收益。

这条路线的核心不是“让 Agent 记住更多”，而是让它在下次工作时**找得到、核得准、接得上、停得住，并能证明这次真的比没有这些状态做得更好**。
