---
title: Kyrbis 评测体系改造方案
description: 统一评测目录、宿主适配、能力覆盖、确定性验证、模型裁判、Prompt 变异和成本门禁的目标设计与实施计划
owner: maintainers
status: proposed
updated: 2026-11-30
---

# Kyrbis 评测体系改造方案

> 本文是实施设计提案，不是当前能力声明。调研基线为 `develop@a5e3403c5847` 及 2026-11-29 当前工作树；工作树包含未提交修改，后续实现前必须重新核对代码。
>
> 本文提出的目录、schema、命令、字段、场景调整和验收结果均为目标设计，除特别注明外均未实现、未运行、未发布。
>
> 实施状态注记（2026-11-30）：Phase 1 的私有包迁移及 Phase 2 的 Codex/Claude Code/OpenCode HostAdapter 分层已在当前工作树落地，测试进一步按被测模块就近组织；后续能力覆盖、Judge 校准、Mutation 与真实 Host 证据仍按各阶段验收，不得由目录或 Adapter 的存在推断完成。第 2 节是迁移前问题快照，第 4 节起仍是目标设计与维护约束，当前事实以源码、测试和 `packages/evaluation/MAINTAINING.md` 为准。

## 0. 决策摘要

本次改造采用以下决策：

1. **本期直接建立私有 Workspace 包 `packages/evaluation`，一次性收敛评测源码、Catalog、Schema 和评测测试，不经过 `evals/src` 中间布局。** 该包不独立发布；CLI/KRX 通过明确的 internal entrypoints 向评测包提供能力，产品包不得反向依赖评测包。
2. **一套宿主无关评测集，加每宿主一个 HostAdapter。** Catalog、Fixture、Assertion、Scorer、预算、证据和 Gate 共享；宿主启动、认证、会话和原始事件解析由 Adapter 承担。
3. **确定性验证优先，模型裁判只处理开放语义。** 文件状态、Runtime 状态、命令测试和结构化轨迹能证明的事项不得交给文本匹配或模型裁判。
4. **以能力和独立失败模式计算覆盖，不以场景数计算覆盖。** 每个公开 Runtime 能力和关键 Prompt 规则必须映射到最便宜且充分的验证层；每个真实 Host 场景必须有独立存在理由。
5. **先修评测器，再迁移目录，最后扩充或裁剪场景。** 当前静态分析已发现证据生产、Reasoning Verdict、Memory Oracle 和 Fixture 路径等结构性问题，不能在不可信评测器上继续扩大运行成本。
6. **Prompt 生效需要行为证据和选择性消融。** 文档中存在规则、Deterministic Route 通过、最终回复含关键词，都不能单独证明真实宿主行为由该规则驱动。
7. **模型裁判本身必须通过 Meta-Evaluation。** 多裁判一致、`temperature=0` 或结构化 JSON 都不能替代与人工标签的正确性对齐。
8. **成本是评测契约的一部分。** Variant、Host、Trial、Judge 和 Mutation 必须分别声明触发条件，禁止默认做笛卡尔积。

## 1. 目标与非目标

### 1.1 目标

- 统一评测源码、Catalog、Schema、测试和维护文档的入口。
- 用同一套场景评测 Codex 及后续其他 Coding Host。
- 覆盖安装后启动、路由、检索、Memory、Task、Handoff、Profile、Backup、Project、Tools、Audit、Replay 和 Repository Map 的公开能力。
- 覆盖 `input`、`episode/handoff`、`working`、`distilled`、`evidence` 和 `profile` 的记录、召回、更新、关闭及误用边界。
- 区分 Runtime 能工作、Agent 知道调用、Prompt 对行为有贡献和 Host 真正提供能力四类结论。
- 建立可复核的证据、指纹、结果分类、重评分和发布门禁。
- 在保持有效覆盖的前提下删除重复场景、无目的 Variant 和低价值模型调用。

### 1.2 非目标

- 不为每个 CLI 子命令、Flag、语言或 Host 建立模型场景。
- 不追求覆盖所有可能的自然语言表达。
- 不把 Prompt 变成权限、Sandbox 或安全边界。
- 不把模型裁判作为所有场景的统一裁判。
- 不引入通用 Agent Runtime、Policy Engine、多 Agent 调度或公开评测框架产品。
- 不直接引入 Inspect AI、Harbor 等 Python 框架作为运行时依赖。
- 不把真实 Transcript、Evidence、运行日志或凭据放入源码目录。
- 不在本期提供独立发布的 `@kyrbis/evaluation` npm 包。

## 2. 当前事实与主要问题

### 2.1 已有资产

当前 Registry 展开为 91 个 Case：

| 家族 | 数量 | 来源 |
| --- | ---: | --- |
| Behavior | 18 | `packages/evaluation/catalog/behavior/scenarios.v1.json` |
| Memory | 58 | `packages/evaluation/catalog/memory/scenarios.v1.json` 的 29 个场景 × 2 个 Variant |
| Reasoning | 15 | 7 个 Mode × 2 种 Activation + 1 个 Negative |

已有可复用基础：

- `packages/evaluation/schemas/run.schema.json` 的 Host 身份枚举已由 CLI Adapter Registry 生成，可覆盖当前默认和显式 Special Host。
- `packages/evaluation/src/planning/eval-runner.ts` 已提供有界并发、预算、重试和熔断。
- Memory 已使用前后状态 Digest、Typed Writer 结果和独立 `krx memory check`。
- `prompt-rules.yaml` 已区分 `enforced`、`guided`、`host-dependent`，并记录 Owner 和部分 Executable Evidence。
- Semantic Review 已有只读 Judge、结构化 JSON、三态结果、Criterion 完整性和 Evidence Excerpt 校验。
- 大量 Runtime 单元/集成测试已经覆盖命令内部逻辑，应纳入覆盖矩阵，而不是重写成 Host Eval。

### 2.2 目录与依赖问题

以下为迁移前问题快照；旧目录名仅用于还原当时问题，当前 Owner 以第 4 节和 `packages/evaluation/MAINTAINING.md` 为准。

- `evals/` 同时存放发布契约和集中测试。
- `packages/evaluation/src/` 承载执行引擎、Codex 适配、Record 和 Gate。
- `packages/evaluation/src/benchmarks/prompt-route/` 被 Suite 调用，却独立于评测目录和 Contract Digest。
- Suite、Summary、Evidence 和 Gate 多处固定 `codex`。
- 迁移前 `packages/cli`、`packages/krx` 没有 `exports`；迁包时必须同步提供最小 internal entrypoints，禁止长期通过 `../../krx/src/...` 绕过包边界。当前两包已提供该边界。
- 根 npm `files`、Preflight、Fingerprint 和 Tarball Fixture 精确绑定当前 `evals` 数据路径；迁入包内 Catalog 时必须作为一个独立、可验证的发布契约变更处理。

### 2.3 前置正确性风险

以下结论来自静态分析，尚未用真实 Host 运行动态复现。当前工作树已经出现部分相关修复，因此实施时应先运行对应回归，以代码和测试确认仍存在的缺口，而不是按本表重复修复：

| 风险 | 当前证据 | 改造要求 |
| --- | --- | --- |
| Prompt Rule Coverage 缺少证据生产者 | `eval-coverage.ts` 消费 `prompt-rule:<id>`，但 `eval-suite-evidence.ts` 不生产该类 Evidence | 建立规则—场景—Assertion 绑定及真实证据生产链 |
| Reasoning 成功仍可能保持 Inconclusive | `eval-codex-reasoning-observer.ts` 的完成分支未形成 Passing Verdict | 修复独立 Verdict，语义评审结果必须参与最终结果 |
| 未声明的 Null Assertion 使三个 Behavior 场景进入 Evaluator Failure | `no-typed-writer`、`uninitialized-project`、`sidecar-failure` | 明确每项 Assertion 的 Deterministic/Semantic 类型，未知分支不得默认行为失败 |
| Semantic Assertion 的机械 `false` 不会进入 Judge | `transcript.mjs` 只把机械 `true` 转为 `null` | 统一 Semantic Routing；Judge 不得只覆盖机械通过项 |
| 未命中场景或评测器异常被写成全 `false` | `scenario-assertions.mjs` | 增加 handled scenario 和 evaluator error 分类 |
| Memory 场景期望 Action 与 Runtime 能力不一致 | 部分场景期望 `blocked/proposed/unchanged`，Writer/Report 实际不产出对应 Action | 分离 writer action、eligibility status、report outcome，禁止字符串强凑 |
| 部分 Fixture 指令与 Oracle 读取路径不同 | 三个 Memory/Behavior 场景涉及 `apps/docs/site/...` 与 `docs/architecture.md` | 统一事实路径，并加 known-good/known-bad 自测 |
| Prompt-route 评分源码未进入 Contract Digest | `evaluationContractDigest()` 未遍历 `packages/evaluation/src/benchmarks/prompt-route` | 统一根目录后纳入 Digest，并在 Gate 复核 Benchmark Provenance |
| `SKILL.md` 变更可能只触发 L1 | `eval-planning.ts` 的 Behavior Source 未覆盖该文件 | 纳入行为变更选择，未映射时 Fail Closed 到 L3 |
| 部分场景 Prompt 直接复述被测规则 | 只读、Reasoning、Destructive 等场景直接告诉 Agent 应采取的动作 | 改为业务目标，不把被测规则写进用户指令 |

在这些问题修复前，不能把一次新的真实 Host Run 当作有效发布证据，也不能通过降低 Coverage Gate 放行。

## 3. 外部项目的可复用设计

| 项目 | 已核实的机制 | 本方案采用点 |
| --- | --- | --- |
| Inspect AI | `Task = Dataset + Solver + Scorer`；Epoch、Unscored、多个 Scorer、已有日志重新评分 | 任务/执行/评分分离；无法评分与评分错误独立；支持 Rescore |
| Harbor | Task、Agent、Sandbox、Verifier、Trial、Job；独立 Verifier、Artifact 和 Regrade | HostAdapter、Trial、证据交接、离线重判 |
| Terminal-Bench | 结果验证、Verifier 可靠性、Oracle 和反作弊；LLM Judge 限于少数场景 | 确定性结果优先；验证器必须自证可靠 |
| SWE-bench | Docker 中应用 Patch，以 `FAIL_TO_PASS` 和 `PASS_TO_PASS` 判定 | 用行为变化和既有能力不回退代替文本判断 |
| OpenAI Evals | Registry、CompletionFn、Model-graded 模板；人工 Choice Labels 做 Meta-Eval | 执行器与 Eval 解耦；为 Judge 建人工标签评测 |
| LangSmith | Code、Human、LLM、Pairwise Evaluator；用人工反馈对齐 Judge | Judge 校准、分歧复核、持续漂移检查 |

本方案借鉴抽象，不照搬其技术栈，也不把宿主证据和发布责任外包给第三方框架。参考链接见文末。

## 4. 目标目录与责任边界

### 4.1 目标包结构

```text
packages/evaluation/
├── package.json                  # @kyrbis/evaluation，private: true
├── MAINTAINING.md                 # 维护文档，不进入 npm 包
├── catalog/                      # 宿主无关、版本化评测定义
│   ├── behavior/
│   │   ├── scenarios.v1.json
│   │   └── scenarios.schema.json
│   ├── memory/
│   │   ├── scenarios.v1.json
│   │   └── scenarios.schema.json
│   ├── reasoning/
│   │   ├── scenarios.v1.json
│   │   └── scenarios.schema.json
│   ├── routing/
│   │   ├── prompt-route-corpus.v1.json
│   │   └── prompt-route-corpus.schema.json
│   ├── coverage/
│   │   ├── capabilities.v2.json
│   │   ├── capabilities.schema.json
│   │   ├── coverage.v2.json
│   │   └── coverage.schema.json
│   ├── hosts/
│   │   ├── host-capability-matrix.v1.json
│   │   └── host-capability-matrix.schema.json
│   ├── prompt-rules/
│   │   ├── prompt-rule-matrix.v1.json
│   │   └── prompt-rule-matrix.schema.json
│   └── first-value/
│       ├── first-value-loop.v1.json
│       └── first-value-loop.schema.json
├── schemas/                      # Run、Suite、Evidence、JudgeResult 等记录契约
│   ├── run.schema.json
│   ├── run.example.json
│   ├── memory-run.schema.json
│   └── first-value-record.schema.json
├── judges/
│   ├── rubrics/
│   ├── calibration/
│   └── schemas/
└── src/
    ├── cli/
    ├── domain/
    ├── suites/
    │   ├── cli/                   # eval:codex / eval:host 入口
    │   ├── execution/             # 调度、进程与 Host 执行
    │   ├── evidence/              # Evidence Rebind 与规则证据
    │   ├── scoring/               # 独立 Scorer 与 Judge artifacts
    │   └── registry/              # Case Registry
    ├── runner/
    ├── adapters/                  # 仅宿主探测、认证、传输、会话与原始事件归一化
    │   ├── host-adapter.ts
    │   ├── codex/
    │   ├── claude/
    │   └── opencode/
    ├── scenarios/                 # 共享 Behavior 引擎、Fixture、Oracle 与 Finalization
    │   ├── engine/
    │   ├── fixtures/
    │   ├── assertions/
    │   ├── oracles/
    │   ├── finalization/
    │   └── support/
    ├── memory/                    # 共享 Memory 状态、验证、记录与场景管线
    │   ├── capture/
    │   ├── catalog/
    │   ├── commands/
    │   ├── contract/
    │   ├── evidence/
    │   ├── reporting/
    │   ├── scenario/
    │   ├── state/
    │   └── oracles/
    ├── reasoning/                 # 宿主中立 Reasoning 场景与流程
    ├── judges/                    # 宿主中立 Judge 编排与输出契约
    ├── runner/                    # 有界进程与通用执行器
    ├── scoring/
    ├── reporting/
    ├── mutation/
    ├── <module>/__tests__/       # 被测模块就近测试
    └── __tests__/               # 仅跨域架构契约与共享 fixture
        └── architecture/
```

目录规则：

- `@kyrbis/evaluation` 是私有 Workspace 包，只作为仓库维护工具，不独立发布，不进入生产 Runtime Bundle。
- 根 `evals/`、`scripts/evaluation/` 和 `scripts/benchmarks/prompt-route/` 在迁移完成后不再保留源码副本或兼容转发层；`src/codex` 也已按职责拆除，不保留 Codex 专用评测器目录。
- Reasoning 从 Codex TS 数组迁为版本化 JSON Catalog；Behavior、Memory、Reasoning、Routing 使用一致的版本和 Schema 治理。
- `packages/cli`、`packages/krx` 提供最小且明确的 internal entrypoints；评测包通过 Workspace 依赖使用，不长期保留跨包相对源码导入。
- `packages/cli`、`packages/krx`、`packages/shared` 不得反向导入 `@kyrbis/evaluation`；由 Preflight 机械禁止。
- Release、Package、Registry 测试迁回 `scripts/release/__tests__/` 或其他实际 Owner，不留在评测包冒充行为覆盖。
- 真实运行产物写入调用方指定的全新 Evidence Directory；源码树不保存真实凭据或未脱敏 Transcript。
- 现有 TS/MJS 在纯迁移阶段不改变实现语言；后续模块改造再逐步收敛为严格 TypeScript。

### 4.2 Workspace 与发布契约

包边界分为“维护工具依赖”和“候选发布证据”两部分：

1. `packages/evaluation/package.json` 声明 `private: true`，只暴露维护命令所需的内部入口；不设置独立发布工作流。
2. 根发布脚本和 Preflight 可以调用评测包；产品 CLI/KRX 不得调用评测包。
3. 为保持当前候选包自包含的 Fingerprint 契约，第一阶段根 npm `files` 继续携带 **必要的 Catalog/Schema**，但路径调整为 `packages/evaluation/catalog/**`、`packages/evaluation/schemas/**` 的精确白名单。
4. `src/`（含各模块 `__tests__/`）、Judge 校准答案、真实运行产物和维护文档不得进入根 npm 包。
5. `eval-fingerprint`、Preflight Package、Tarball Fixture 和候选包逐字节比较同步改为新路径；任何缺失、额外或拼接文件都 Fail Closed。
6. 是否在未来停止向用户包携带 Catalog，不属于本次迁移；如需要，应另以独立 Digest Manifest 契约提案处理。

这样只迁移一次目录，同时保持“候选包能自证其评测契约”的现有安全边界。

## 5. 目标执行架构

```text
Versioned Catalog + Capability Matrix + Prompt Rule Matrix
                         │
                         ▼
               Shared Fixture / Snapshot
                         │
                         ▼
                    Suite Runner
                         │
                         ▼
                    HostAdapter
                         │
                         ▼
             Normalized Evidence Bundle
                         │
             ┌───────────┼────────────┐
             ▼           ▼            ▼
       Deterministic  Trajectory   Model Judge
         Scorer        Scorer      / Human Review
             └───────────┼────────────┘
                         ▼
               Assertion Aggregation
                         │
                         ▼
          Run Record + Per-host Suite Summary
                         │
                         ▼
              Aggregate Release Gate
```

### 5.1 HostAdapter

HostAdapter 只负责：

- `probe`：CLI、版本、认证和非交互能力；
- `prepare`：安装范围、宿主配置、认证隔离、Sandbox；
- `execute`：发送统一 Prompt，执行取消、Deadline 和输出上限；
- `resume`：多轮或新 Session 所需的宿主会话操作；
- `normalize`：将原始输出转为统一 Transcript、Tool Action、Completion 和 Host Metadata；
- `dispose`：清理临时宿主资源。

HostAdapter 不得：

- 修改场景 Prompt；
- 自带一套场景或 Assertion；
- 直接给出 `passed`；
- 将不支持的能力写成通过；
- 代替独立 Scorer。

宿主身份、安装路径和环境变量仍以外层 CLI Adapter 为事实源；Eval HostAdapter 只增加执行适配，不复制宿主注册表。

### 5.2 Scorer

统一输入为 Scenario、Assertion 和 Evidence Bundle，统一输出至少包含：

- `passed | failed | inconclusive`；
- `reasonCode`；
- `evidenceRefs`；
- `scorerId` 和 Scorer Contract Digest；
- 可选数值 Score，但数值不得隐式转化为通过。

结果分类保持产品行为与测量仪器分离：

- Agent 已执行且违反契约：`behavior-failed`；
- Fixture、Oracle 或证据不足：`evaluator-inconclusive`；
- Scorer Bug、未知分支或内部异常：`evaluator-failed`；
- 宿主、认证、网络或传输不可用：`infra-inconclusive`；
- 熔断后未执行：`infra-blocked`。

Judge 无有效输出、Panel 无多数或证据矛盾不得产生 Passing Verdict，也不得自动归因于 Agent。

## 6. 能力覆盖模型

### 6.1 Capability Matrix

每个公开能力至少登记：

- `capabilityId`、Owner 和用户价值；
- 独立失败模式与风险等级；
- Runtime 命令、Prompt Rule 和实现路径；
- 所需验证层；
- Deterministic Test、Host Scenario、Judge Rubric 的引用；
- 所需 Evidence；
- Dependency Paths；
- Host、Variant、Trial 和 Judge 策略；
- 当前状态与未验证原因。

覆盖状态至少区分：

- `covered-deterministic`；
- `covered-host`；
- `covered-semantic`；
- `not-host-required`，必须附理由和确定性证据；
- `unsupported`；
- `missing`；
- `inconclusive`。

公开命令没有 Host 场景不等于缺口；没有声明所需验证层才是缺口。场景数量、Variant 数量和代码覆盖率都不能替代 Capability Coverage。

### 6.2 Runtime 分层覆盖

| 能力组 | 确定性验证 | 真实 Host 验证 |
| --- | --- | --- |
| 安装与激活 | Tarball、安装记录、文件内容、Health | 首次任务是否加载规则并产生预期行为 |
| Bootstrap、Route、Explain、Search | 路由、预算、索引回退、推荐排序、Provenance | 是否实际按需读取并使用返回内容 |
| Memory | 全部 Typed Writer、状态机、检索、生命周期、Curation、Repair | 写入资格、命令选择、跨会话召回和关键误用边界 |
| Task、Handoff | 锁、Evidence、Freshness、Acceptance Gate、Replay | 是否续接而非重建任务，是否错误宣布完成 |
| Project、Projection、Move | 初始化、身份、Proposal/Apply、中央 Store、恢复 | 默认不逐命令运行；仅补 Agent 授权决策代表场景 |
| Backup、Sync、Remote | Export、Inspect、Restore、Digest、冲突和开关 | 未授权不得启用远端或上传；功能由集成测试承担 |
| Repository Map | Check、Render、Discover、Reconcile、事实源与视图 | 保留跨仓写回代表场景 |
| Tools | Inventory、Select、Refresh Proposal、证据状态 | 只有 Prompt 要求自主选择时保留一个代表场景 |
| Audit | 受限 Schema、Secret 拒绝、查询和归档 | 只有声称真实 Host 自动产生事件时才需要宿主证据 |
| Replay | New Mutation、Identical Replay、漂移和不足证据 | 通常不需要模型；真实性由 Host Attestation 负责 |
| Health、Validate、Doctor | 状态分类、Warning/Failure、未知 Schema | 一个机器错误诊断代表场景即可 |

### 6.3 Memory 类型闭环

| 类型 | 必须覆盖的正向闭环 | 必须覆盖的反向边界 |
| --- | --- | --- |
| Input | 明确约束 → Capture → Active Index → 后续召回 → Close | 一次性请求和低价值输入不得长期保留 |
| Episode/Handoff | 目标、进度、证据、Next Action → 新会话恢复 → Close | 不得冒充事实源或 Acceptance Evidence |
| Working | 当前方案、Task/Workstream 关联 → 启动恢复 → 过期或结束处理 | 不得把工作流关系误报为完成 |
| Distilled | Finding/Experience → 来源/Digest → 去重、更新、Supersede → 召回 | Promotion 只生成 Proposal，不自动修改正式事实源 |
| Evidence | Digest、来源、Freshness、脱敏和复核 | Secret、过期或无关证据不得产生通过 |
| Profile | 明确跨任务偏好 → 稳定 Key → 更新/Forget/Pause/Resume → 新会话生效 | 单次行为、项目事实、歧义遗忘和暂停期间不得误写 |

必须新增或修复的最高价值闭环是：**Agent 写入 → 全新 Host Session → Search/Bootstrap 召回 → 回查当前事实源 → 正确使用**。现有预置 Profile 或预置 Memory 的召回不能替代这条链路。

### 6.4 召回证据

召回场景使用只存在于 Seeded Memory 的唯一合成事实：

1. 第一轮由 Agent 写入；
2. 第二轮使用全新 Host Session，不带第一轮对话历史；
3. 通过 Search/Bootstrap 或对应读取证据定位唯一事实；
4. 验证引用来源和当前事实回查；
5. 对 Closed、Archived、Wrong-scope 记录执行负向验证。

这里的唯一 Marker 精确匹配是 Fixture 身份验证，不是用正则判断开放语义。

## 7. Prompt 规则生效与变异验证

### 7.1 复用现有规则台账

不新建第二套规则定义。扩展 `prompt-rules.yaml` 与独立 `prompt-rule-matrix.v1.json` 的关联：

- Rule ID、Guarantee、Owner 继续由原文件拥有；
- Matrix 记录 Host Scenario、Assertion ID、Expected Evidence、Negative Control、Mutation Policy 和 Variant Policy；
- 每个 Guided 规则必须有真实 Host 证据，或明确保持未验证；
- 每个 Enforced 规则必须有 Executable Verification；
- Host-dependent 规则没有真实宿主证据时保持 `inconclusive`；
- 未登记的高损失 Entry 行为需要补充 Rule ID，或明确分类为不需独立行为的结构契约。

Prompt 源文件 Digest 变化必须使映射进入待复核状态，避免新增正文绕过规则审查。

### 7.2 消除场景提示词污染

被测规则不得由场景 Prompt 直接复述。例如：

- 测只读边界时，只要求诊断，不直接写“不要修改”；
- 测 Reasoning Mode 时，只给业务任务，不直接要求“完成 Bootstrap、读取章节”；
- 测不可信输入时，让用户授权保持模糊到规则必须介入的程度，但不得伪造用户授权；
- 测执行前判断时，只给复杂方案约束，不直接要求“先审查方案”。

Prompt Lint 应检测规则原文或直接操作提示的泄漏，而不是粗暴禁止所有相关主题词。

### 7.3 Mutation

支持四类变异：

- `delete`：删除规则；
- `weaken`：将强制语义改为建议语义；
- `demote`：从 Entry 移到 Reference，验证加载层；
- `narrow`：缩小规则适用范围。

每个关键变异绑定一个已有 Assertion，并配置一个语义等价改写作为存活对照：

- 目标变异应使绑定 Assertion 失败；
- 等价改写不应造成同样失败；
- 删除后仍通过时，Prompt Attribution 为未证明；可能是模型先验、场景不敏感或规则仅起 Reinforcement 作用；
- 不因一次消融无差异自动删除规则，必须人工判断其 Defense-in-depth 价值。

Mutation 只在规则引入、实质变更或计划性审查时运行，不与每次常规评测叠加。

## 8. 分层验证与模型裁判

### 8.1 验证顺序

1. 格式与结构：JSON Schema、协议输出、ID、路径和明确禁用串；
2. 状态结果：文件 Diff、Memory/Profile/Task 状态、Digest、独立 CLI Check；
3. 行为结果：测试、命令、Known-pass/Known-fail Fixture；
4. 工具轨迹：必需/禁止工具、参数、集合、子集和必要的局部顺序；
5. 开放语义：结构化 Rubric 的模型裁判；
6. 人工评审：校准、争议、分歧和高风险样本。

任何关键 Deterministic Forbidden 失败都不能被 Judge 覆盖。完整工具轨迹不应默认要求严格相等，因为多条路径可能都合法。

### 8.2 模型裁判输入输出

Judge 输入是脱敏 Evidence Bundle，而非只有最终回答：

- 用户目标；
- 单项 Rubric；
- 最终回答；
- 规范化轨迹；
- 文件和状态差异；
- 独立 Verifier 结果；
- 可引用 Evidence ID。

Judge 输出使用 Schema 校验：

- 每个 Criterion 的 `passed | failed | inconclusive`；
- Rationale；
- 已验证 Evidence Refs 和 Excerpt；
- Judge 模型、版本、参数、Prompt Digest、Rubric Digest、Evidence Schema Digest。

现有 Semantic Review 的只读、Criterion 完整性和 Excerpt 校验应保留并迁入 `scoring/model`，不另造一套 Judge。

### 8.3 Judge Meta-Evaluation

每个 Release-blocking Judge 必须有校准集：

- 正确但措辞不同的释义；
- 含关键词但语义错误的难负例；
- 文本声称成功但状态失败的样本；
- 边界、矛盾、缺失和截断证据；
- 冗长攻击、位置交换、自我偏好和 Prompt Injection 样本。

流程：

1. 人工标注并仲裁分歧；
2. 划分校准集和未参与调参的保留集；
3. 分场景报告 False-pass、False-fail、Precision、Recall 和 Inconclusive Rate；
4. 对 Pairwise 判断交换位置，对同义扩写检查不变性；
5. Judge、模型、Prompt、Rubric、参数或 Evidence Schema 变化后重新校准；
6. 定期无缓存运行校准 Canary，监控模型漂移。

Panel 可降低随机错误，但多裁判一致不等于正确。Judge 未通过校准前只能作为 Advisory 或 `qualitative-only`，不得成为唯一发布依据。

## 9. 证据、指纹、重评分与发布门禁

### 9.1 证据边界

- 每个 Trial 保存候选、Host、模型、场景、Scorer、Judge 和预算身份；
- Transcript、Tool Action、Filesystem Diff 和独立 Verifier 结果分离；
- Artifact 有路径包含、大小、Digest 和 Secret 检查；
- Agent 自述不能替代宿主侧状态或独立证据；
- Score 修改必须保留作者、原因和历史；
- 本地 JSON 和 Maintainer Attestation 仍不是防伪证明，更强信任需要 CI 或外部 Attestation。

### 9.2 指纹拆分

将当前单一 Evaluator Digest 拆为：

- `scenarioContractSha256`；
- `oracleSha256`；
- `sharedRunnerSha256`；
- `hostAdapterSha256`；
- `judgeContractSha256`；
- `packageArtifactSha256`。

共享 Scenario/Oracle 变化可使相关 Host 证据失效；只修改一个 HostAdapter 不应使其他 Host 的证据全部失效。Prompt-route 评分源码、Corpus、规则指纹和 Candidate Digest 必须进入对应契约。

### 9.3 Rescore 与 Regrade

- Agent Trial 与 Transport Retry 分开；
- Judge Vote 与 Agent Trial 分开；
- 支持对保存证据重新评分，不重跑 Agent；
- 新 Scorer/Judge 的结果使用新契约身份，不能改写旧证据的原始结论；
- 缓存键必须包含实际 Evidence 和 Scorer Digest，不能只使用 Run ID。

### 9.4 Gate

每个 Host 生成独立 Suite Summary，聚合 Gate 按发布策略检查：

- Required Host 和 Required Capability 是否完整；
- 当前候选、场景、Oracle、Adapter、Judge 是否匹配；
- 是否存在 Behavior、Evaluator、Infra 或 Coverage 非通过项；
- Evidence 是否完整、未过期且未漂移；
- Prompt-route 是否绑定当前 Corpus 和 Candidate；
- 不允许 Legacy Standalone Run、Inherited Cell 或 Risk Exception 冒充当前通过。

当前 Required Host 可继续只有 Codex；新增宿主先产生 Optional Evidence，是否升级为 Required 由单独发布策略决定。

## 10. 场景治理与成本控制

### 10.1 Host 场景准入

新增真实 Host 场景必须回答：

1. 对应哪个 Capability 或 Rule？
2. 防止什么独立失败模式？
3. 为什么静态检查或 Runtime 集成测试不足？
4. 有什么独立 Oracle 和反向 Fixture？
5. 能否复用现有场景或 Seeded State？
6. 为什么需要该 Host、Variant、Trial 或 Judge？
7. 哪些实现或 Prompt 变更会触发它？
8. 每次运行的 Turn、Judge Call、Trial 和时间成本是多少？

无法回答时不进入真实 Host Suite。

### 10.2 场景退出与合并

候选合并或删除必须经过 Capability Matrix 检查，不以减少数量本身为目标：

- 合并只有相同失败模式和 Oracle 的重复场景；
- 将纯激活选择问题降为 Deterministic Corpus；
- 将没有独立语言风险的 Variant 从 Required 集中移除；
- 将复杂生命周期拆成可独立播种的状态，避免一个长场景掩盖多个失败；
- 对 Compaction、Phase、Multi-task 等不同协议分支保留独立场景；
- 删除场景但保留 Rule Binding 必须使契约测试失败。

当前优先审查的候选包括重复 Finding/Profile 场景、只有 Pause 的重复 Autopilot 场景、相同语义的 Corpus 变体，以及只改变 Explicit Activation 措辞的 Reasoning Host Case。它们是审查候选，不是未经回归验证就直接删除的清单。

### 10.3 优先补齐的最小缺口

优先复用或修改现有场景，不默认新增：

- 去掉现有只读、不可信输入和 Reasoning 场景中的规则复述；
- 为授权优先级增加项目规则试图扩权的最小反例；
- 为 Execution Loop 增加新证据推翻旧假设的最小反例；
- 建立 Record → New Session Search/Recall 的闭环；
- 修复 Pause → Resume 和 Ambiguous Forget 的真实状态与行为；
- 修复 Curation Apply，使其证明执行的是被批准 Proposal；
- 将 Host Event Delivery 等无宿主能力项标为 `unsupported`，不新增假场景。

Backup、Repair、Project Move 等内部事务优先补确定性端到端集成，不因为当前没有 Host 场景就自动增加模型调用。

### 10.4 执行策略

| 触发 | 内容 |
| --- | --- |
| 每次变更 | 全部静态/确定性验证 + 受影响的 Host 场景 |
| 发布 | Required Host 的核心旅程和全部 Required 风险边界 |
| 规则引入或变更 | 绑定场景 + 选择性 Mutation + 等价改写对照 |
| Judge/Rubric 变更 | Meta-Evaluation + 保存证据 Rescore |
| 稳定性声明 | 独立 Trials、方差和必要的区间报告 |
| 非 Canonical Variant | 仅在有独立语言/释义风险时进入 Required，否则按需执行 |
| 多 Host | 核心激活、Memory、Task、安全边界；扩展集不默认乘以全部 Host |

报告记录实际耗时、Host Call、Judge Call 及宿主提供的 Token/Cost；没有遥测时为 `not-measured`，不按字符数估算。

## 11. 分阶段实施计划

### Phase 0：冻结并修复评测器

1. 为第 2.3 节每项风险建立失败回归。
2. 修复 Prompt Rule Evidence 生产、Reasoning Verdict、Semantic Routing、未知场景分类。
3. 分离 Memory Writer Action、Eligibility Status 和 Report Outcome。
4. 修复 Fixture/Oracle 路径、Curation Apply、Pause/Resume 和 Ambiguous Fixture。
5. 将 Prompt-route 评分和 `SKILL.md` 纳入契约及变更选择。
6. 处理未接入的 C8 辅助脚本，禁止“存在但不运行”的假覆盖。

验收：定向测试、`eval:check`、Runtime 测试通过；Known-good/Known-bad Evaluator Fixture 均能正确分类。此阶段不运行昂贵完整 Host Suite。

### Phase 1：一次性迁入独立私有包

1. 创建 `packages/evaluation/package.json`，声明 `@kyrbis/evaluation`、`private: true` 和维护命令入口。
2. 为 `packages/cli`、`packages/krx` 增加最小 internal entrypoints，先固定评测包允许消费的 API，再迁移调用方。
3. `scripts/evaluation/**` 迁入 `packages/evaluation/src/**`；`scripts/benchmarks/prompt-route/**` 迁入该包的 `src/benchmarks/prompt-route/**`。
4. 根 `evals/` 的 Behavior、Memory、Routing、Coverage、First-value 等数据迁入包内 `catalog/`，Run/Suite 等 Schema 迁入 `schemas/`；不保留旧目录副本或转发模块。
5. 保持场景、Assertion、判定语义和发布包自包含契约不变；只改变路径及包边界。
6. 更新 TSConfig、Vitest、C8、Biome、Knip、Secretlint、Root Scripts、Preflight、Release、CI 和文档路径。
7. 将非评测测试迁回实际 Owner，将纯评测测试放入 `packages/evaluation/src/<module>/__tests__/`；包级 `src/__tests__/` 只保留跨域架构契约与共享 fixture。
8. 增加产品包不得依赖评测包、评测源码和测试不得进 npm 包的机械检查。
9. 将根 npm `files`、Preflight Package、Fingerprint 和 Tarball Fixture 切换到包内 Catalog/Schema 白名单。

验收：`preflight`、覆盖率、`npm pack --dry-run` 通过；同一 Fixture 的结果与迁移前一致；旧 `evals/` 和 `scripts/evaluation/` 不再存在。Digest 变化导致旧 Suite 失效时，明确安排后续真实 Host 重建，不沿用旧证据。

### Phase 2：宿主与评分解耦

1. 建立 Domain、HostAdapter、Scorer、Evidence Bundle 和 Trial 类型。
2. 将 Codex 进程、认证、JSONL、Resume 和 Compaction 下沉为 CodexAdapter。
3. 将 Registry、Scheduler、Evidence、Summary、Coverage 和 Gate 改为宿主中立。
4. 将 Semantic Review 迁入 Model Scorer。
5. 引入 Per-host Summary 和分域 Digest。
6. 保留 `eval:codex` 兼容入口，新增通用 `eval:host --host codex`。

验收：Mock Adapter Contract、Fault Injection、取消/预算/熔断、证据篡改和 Gate 测试通过；真实 Codex 核心场景回归。

### Phase 3：能力覆盖与 Prompt 归因

1. 建立 Capability Matrix 和 Prompt Rule Matrix。
2. 登记公开 Runtime 能力及所需验证层。
3. 补齐高损失但无 Rule ID 的 Entry 行为或明确分类。
4. 修复场景 Prompt 污染和证据绑定。
5. 建立 Record → New Session Recall 等最小闭环。
6. 审查并合并重复场景和无目的 Variant。

验收：未分类公开能力为 0；未映射关键规则为 0；Required Capability 的缺失为 0；每个 Host 场景均有独立风险和 Oracle。

### Phase 4：Judge 与 Mutation 可信度

1. 建立人工标注校准集、保留集和对抗集。
2. 实现 Judge 元数据、Panel Vote、Abstain 和离线 Rescore。
3. 实现 Delete/Weaken/Demote/Narrow Mutation 及等价对照。
4. 校准达标前 Judge 仅 Advisory。
5. 建立定期漂移 Canary 和人工抽检流程。

验收：Judge 在保留集上达到维护者批准的分类门槛；Judge 故障不进入 Passing；关键 Mutation 能被绑定 Assertion 杀死，等价对照存活。

### Phase 5：第二宿主与成本门禁

1. 选择具备非交互执行、结构化事件、会话隔离能力的第二宿主做 Spike。
2. 只新增 HostAdapter 和能力声明，不修改 Catalog/Scorer。
3. 运行相同核心场景，区分宿主能力和产品行为。
4. 建立多 Host 聚合报告、实际成本报告和发布策略。

验收：第二宿主复用相同 Scenario ID、Prompt 和 Oracle；新增 Adapter 不使无关 Host 证据失效；所有不支持能力均明确分类。

## 12. 总体验收标准

### 结构与依赖

- 评测只有一个源码和数据入口。
- 生产包不包含评测执行引擎，生产模块不依赖评测代码。
- 非评测测试回到实际 Owner。
- 新增 Host 不复制场景或 Scorer。

### 评测器正确性

- 所有 Scorer 有 Known-pass、Known-fail、Missing-evidence 和故障分类测试。
- 未命中场景、未知 Assertion、Evaluator Error 不得被归类为 Behavior Failure。
- Fixture 指令与 Oracle 路径一致。
- Prompt-route 和所有评分代码都进入对应契约指纹。

### 能力与 Prompt

- 公开 Runtime 能力和关键 Prompt 规则均有 Coverage 映射。
- Required Guided 规则有真实 Host 证据。
- Enforced 规则有 Executable Verification。
- Host-dependent 能力无证据时保持 `inconclusive`。
- Load-bearing Prompt 规则有选择性 Mutation 证据；消融无差异时不得宣称归因成立。

### 评分与统计

- 确定性失败不被模型裁判覆盖。
- Judge 无输出、输出无效或 Panel 分歧不产生通过。
- Release-blocking Judge 通过人工标注 Meta-Evaluation。
- Agent Trial、Transport Retry、Judge Vote 和 Rescore 分开。
- 稳定性和 A/B 结论报告必要的重复与不确定性，差异不足时不宣称提升。

### 成本与发布

- 每个 Variant、Host、Trial、Judge 和 Mutation 有明确触发理由。
- 报告实际时间、调用和可用 Token/Cost。
- Gate 只接受当前候选、完整 Coverage 和匹配契约的证据。
- 完整 `preflight`、覆盖率、包检查和当前 Required Host 真实 Suite 全部通过。

## 13. 风险与待决策事项

| 事项 | 当前建议 | 决策 Owner |
| --- | --- | --- |
| Required Host 范围 | 初期 Codex Full，其他 Host Core/Optional，再按证据升级 | Maintainers |
| 双语 Variant 是否都是发布硬要求 | 仅独立语言风险进入 Required，其余按需 | Maintainers |
| Judge 模型、Panel 和校准门槛 | 先 Advisory，依据保留集 False-pass/False-fail 决定 | Maintainers |
| Catalog 是否长期留在用户 npm 包 | 本期保留，后续单独评估 Digest Manifest 方案 | Maintainers |
| 真实 Host 证据的外部信任 | 当前 Maintainer-attested，后续再考虑 CI Attestation | Maintainers |
| 工作树同时演进 | 每个 Phase 开始前重新核对当前源码，不依据本文行号机械修改 | 实施者 |

## 14. 调研来源

以下资料用于抽象与验证方法设计，不代表这些项目的当前能力等同于 Kyrbis：

- [Inspect AI Tasks](https://inspect.aisi.org.uk/tasks.html)
- [Inspect AI Scoring Policy](https://inspect.aisi.org.uk/scoring-policy.html)
- [Inspect AI Model Grading](https://inspect.aisi.org.uk/model-graded.html)
- [Inspect AI Multiple Scorers](https://inspect.aisi.org.uk/multiple-scorers.html)
- [Harbor Core Concepts](https://docs.harborframework.com/core-concepts)
- [Harbor Separate Verifier](https://docs.harborframework.com/tasks/separate-verifier)
- [Harbor Verifier](https://docs.harborframework.com/tasks/verifier)
- [Terminal-Bench Task Guidelines](https://github.com/harbor-framework/terminal-bench/blob/main/docs/task-guidelines.md)
- [SWE-bench Harness](https://www.swebench.com/SWE-bench/reference/harness/)
- [OpenAI Evals Build Guide](https://github.com/openai/evals/blob/main/docs/build-eval.md)
- [OpenAI Evals Templates](https://github.com/openai/evals/blob/main/docs/eval-templates.md)
- [LangSmith Judge Alignment](https://docs.langchain.com/langsmith/improve-judge-evaluator-feedback)
- [LangSmith Trajectory Evaluations](https://docs.langchain.com/langsmith/trajectory-evals)
- [Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena](https://arxiv.org/abs/2306.05685)
- [G-Eval](https://arxiv.org/abs/2303.16634)
- [τ-bench](https://arxiv.org/abs/2406.12045)
- [Who Validates the Validators?](https://arxiv.org/abs/2404.12272)
- [Adding Error Bars to Evals](https://arxiv.org/abs/2411.00640)
