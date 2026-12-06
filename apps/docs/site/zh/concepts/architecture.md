---
title: 架构设计
description: Kyrbis 的分层、数据流、组件边界与关键取舍
owner: maintainers
audience: users-and-maintainers
status: active
updated: 2026-11-30
---

# 架构设计

Kyrbis 是**跨 Host 的 Personal Harness 分发与工作状态控制层**。它把宿主中立的规则、文档和本地 Runtime 安全接入 48 个默认 Host（包括 Codex、OpenCode、Kimi Code CLI、Zed Agent、DeepSeek Harness 与 Pi Agent）以及显式 special 项 Claude Code、Cursor，但不替代这些宿主的 Agent Runtime。宿主负责运行 Agent，Kyrbis 负责把你的工作方式安全地带入并延续下去。

公开能力分成三种状态：**已实现（Implemented）** 表示代码与可执行证据都存在；**由宿主负责（Delegated to the Host）** 表示 Kyrbis 只提供 guidance 或接入点；**不支持（Unsupported）** 表示当前明确不声称拥有。逐项 owner 和证据路径见[能力声明—证据矩阵](https://github.com/Alessandro-Pang/kyrbis/blob/main/apps/docs/site/capability-evidence.yaml)。

## 先记住一个模型

```mermaid
flowchart BT
  CLI["Kyrbis 外层 CLI<br/>Host Adapter · SafePath<br/>staging · 备份 · 事务"]
  Harness["安装后的 Personal Harness<br/>短规则入口 · 文档路由<br/>Memory · Task · 有限审计"]
  Host["Coding Agent 宿主<br/>模型循环 · 工具/MCP<br/>sandbox · 权限批准 · 成本"]

  CLI -->|"安装 · 升级 · 恢复"| Harness
  Harness -->|"读取规则 · 运行本地命令"| Host
```

三层分别负责 Agent 的运行、工作方式的发现与延续，以及跨宿主分发。判断一项能力时，先确认它属于哪一层，再找对应的实现或责任方。

## 为什么分成两层

外层 `packages/cli/src/` 必须知道 Codex Home、Cursor 项目目录、Claude 配置目录这些宿主事实，也必须处理安装事务；内层 `packages/krx/` 则必须保持宿主中立，才能在不同 Agent 中复用同一套文档、Memory 和 Task 契约。发布后的 npm 包注册两个命令：`kyrbis` 只执行外层安装器命令，`krx` 执行全部 Runtime 子命令，直接运行 npm 包根目录中与安装器同版本的 `dist/krx.mjs`；两层源码不合并，Runtime 也不复制到任何用户目录。

两个反面假设可以说明为什么不能混：如果把宿主路径写进模板，每增加一个宿主都会污染核心；如果让每个 Adapter 复制一整套业务逻辑，不同宿主又会迅速漂移。因此项目规则明确要求：**宿主身份、路径和环境变量留在 Adapter，通用 Harness 能力留在分发模板。**

## 四个实现平面

### 1. Distribution：把 Harness 安全送到目标位置

外层 `packages/cli/src/` 包含 CLI、Adapter、安全路径、操作锁、staging、备份、当前安装记录以及 restore/uninstall 事务。一次多宿主 Host 文件操作先完整预检所有 Adapter，再开始写入；中途失败按已提交步骤逆序回滚。只处理 schema 4 当前记录，不读取或迁移旧记录。你在[快速开始](/guide/getting-started)看到的 dry-run 预览，就是这层的产物。

### 2. Guidance & Context：让 Agent 找到合适信息

`template/entry/AGENTS.md` 是短入口，只保留高损失边界和发现顺序；详细内容位于 `template/skills/krx-harness/docs/`，由 manifest、route 和 search 按任务发现。项目内更具体的规则、skill、代码和测试仍优先于通用个人规则——离现场更近的信息永远赢。

`template/skills/krx-harness/` 本身按 [Agent Skills](https://agentskills.io/specification) 约定打包成一个名为 `krx-harness` 的 skill：`SKILL.md` 是宿主可发现的入口，`docs/` 是路由语料，`assets/` 放模板与 schema。skill 内没有脚本或 Runtime 副本——全局 `krx` 是唯一公开 Runtime 入口，直接执行 npm 包根目录中同版本的 `dist/krx.mjs`。安装时，外层 Adapter 只向宿主渲染普通的 always-on 指令文件（`AGENTS.md`，Claude Code 另加 `CLAUDE.md`，Cursor 另加 `.mdc` 规则），不是符号链接；skill 的安装与卸载完全交给固定版本的生产依赖 `skills@1.7.6`：安装器把包内模板渲染成临时 skill 源后调用 `skills add`，卸载时调用 `skills remove`，skill 的规范副本与宿主链接由 `skills` 拥有和维护（全局规范副本在 `~/.agents/skills/krx-harness`，Claude Code 的 `~/.claude/skills/krx-harness` 等宿主目录由 `skills` 管理）。这是一种混合布局，而不是「全部改成 skill」：skill 的加载由模型按需决定，无法承载授权边界、启动时的 bootstrap/route 和回合结束前的 Memory 沉淀，这些仍由 always-on 的规则入口负责；skill 提供的是宿主原生的发现渠道。单一事实源是 npm 包本身：所有宿主共用同一个包版本，升级一次覆盖所有宿主，宿主之间不会漂移到不同的 Harness 版本；Kyrbis 不创建也不依赖 `~/.agents/kyrbis` 共享目录。

用户所有的 Personal overlay 还维护 Repository Map：以有类型的直接关系连接 provider、contract 和 consumer，并用两侧权威来源约束写入。它帮助跨仓任务定位 owner 与影响面，但不替代项目架构文档、实时拓扑或部署状态。

这层提供 guidance，不提供 enforcement。Agent 是否遵循自然语言规则仍受模型和宿主影响；真正必须成立的约束要落到代码、schema、测试、CI 或宿主权限系统。

### 3. Work State：跨会话保存线索与任务契约

内嵌 Runtime 在中央 project store 中维护非权威 Memory 和 Task ledger：Memory 使用 schema 2 的 SQLite 元数据 + Markdown 正文，用于重新发现经验；Task 使用同一 store 内独立的 `tasks/` 根，记录目标、状态、检查点、下一步、验收条件和证据，只接受 schemaVersion 4。checkout 内的 `.agent-docs/` 只是可选受控 projection。并发写入持有任务锁，`complete` 只能通过 acceptance gate。

这层不会自动把 Memory 提升成规则或源码。可持续学习需要提案、核对和明确的写入目标，避免历史推断污染事实源。Memory capture eligibility 由只读的 negative-first evaluator 判定；用户任务是否只读，不直接决定 sidecar 资格。evaluator 用稳定的 status/reason code 区分跳过、提案、阻塞和未判断。实际 mutation 只能进入对应的 typed writer，并由写入结果确认 created、updated 或 unchanged。判定和写入是两个独立环节。

### 4. Verification：区分可重复门禁与真实宿主证据

tests、schema、preflight、覆盖率与包检查验证仓库内确定性契约。完整的 Host Eval 应把真实宿主运行得到的工具、文件和 verifier 证据绑定到精确候选 tarball；仓库中的 `eval:validate` 与 `eval:gate` 只负责检查记录结构、覆盖与 release policy。

`eval:gate` 是 executable release gate，但它只校验 maintainer-attested record structure 的候选绑定、结构、一致性与覆盖。它不会启动第三方宿主，也不负责登录或认证，更不能证明记录确由真实 Host 产生；可信来源需要外部 CI、签名 attestation 和人工复核。详见[证据与评测](/concepts/evidence-and-evaluation)。

## Monorepo 工作区边界

仓库使用 pnpm workspace 管理应用与内部包：`apps/docs` 负责 VitePress 文档站点；`packages/cli` 负责宿主 Adapter 与安装生命周期；`packages/krx` 是宿主中立 Harness Runtime；`packages/shared` 只承载 CLI 与 Runtime 共用的宿主中立叶级原语；`packages/evaluation` 是私有、Dev-only 的 Catalog、HostAdapter、Runner、Scorer、Evidence 与 Eval Gate 工作区。当前 npm 发布仍由根 `kyrbis` 包负责，Shared 在构建时内联，评测源码、测试、catalog、schema 与校准答案不得进入生产 Runtime 或 npm 包。

工作区边界首先表达 owner 和依赖方向，不自动改变 npm 发布拓扑。Runtime 不得依赖外层 CLI 或具体 Host Adapter，Shared 不得依赖任一调用方；Evaluation 只能消费 CLI/KRX 显式公开的 internal entrypoints，CLI、KRX、Shared 不得反向依赖 Evaluation；文档站点不得依赖 CLI 内部实现。只有完成独立构建、测试、版本与回滚验证后，工作区才可进一步拆分为独立发布包。先有证据，再动结构。

## 机械化架构契约

分层和写入边界不只写在本文里，`preflight` 会机械检查以下不变量：

- 内嵌 Runtime 的 `lib` 不得依赖 `commands`，一个 command 也不得依赖另一个 sibling command；公共行为应下沉到 `lib`，由多个入口复用。
- typed work-state command 不得直接调用文件系统写入 API。Memory、Task 与 Handoff 的 mutation 必须进入所属的 store/transaction，再复用 SafePath、secret scan、锁、原子写和失败回滚。
- Task 的 `complete` 路径必须在持久化之前调用 `assertTaskCanComplete`；该检查是 acceptance gate 的机械入口，不能由 Prompt、completion curation 或普通 checkpoint 代替。
- Host identity、专属路径、环境变量与 hook 只能由外层 Adapter 拥有；portable template 的静态检查拒绝这些身份泄漏。
- `preflight` 从 Adapter registry 派生完整目标集，并在隔离 clean room 中通过已构建外层 CLI 执行 dry-run、安装、状态、内嵌 Runtime 校验和卸载；新增 Adapter 若未进入这条 package-facing 生命周期会直接失败。
- `apps/docs/site/capability-evidence.yaml` 中每个 capability claim 必须使用唯一 ID。`implemented` 不仅要指向实现，还必须指向 executable verification；`delegated` 和 `unsupported` 则必须指向公开边界，不能靠措辞强度提升保证等级。

这些检查证明仓库内的确定性结构与 Adapter 安装事务没有漂移；它们不证明真实 Host 已执行规则，也不把自然语言 guidance 升级为权限强制。文档说出来的和机器证出来的，始终分开记账。

## 一次安装的事务边界

有副作用的生命周期操作共享同一套安全骨架，按固定顺序执行：

1. canonicalize 用户选择的 Agent home 或项目根；
2. 校验 output、record、backup 与 ignore path 的 lexical containment；
3. 对授权根和现存路径段执行 `lstat`，默认拒绝 symlink、junction 与 reparse path；
4. 按稳定路径顺序获取跨进程 operation lock；
5. 在授权根内 staging payload，校验生成结果；
6. commit 前全量复检，每次 mkdir、rename 或 write 前再检查直接目标；
7. 失败时只回滚本次记录的精确路径；install/restore/uninstall 各自只有一个文件回滚事务。

七步是实现层的安全骨架，不是用户要记住的七条命令。Host 文件与 `skills` 管理的 skill 是两个事务：后者在 Host 提交后失败时按部分完成报告，不虚称整体回滚；卸载先完成 Host 文件再移除 skill。用户指南把同一过程压缩为“预览 → 写入 → 核对”三个动作；[工作原理](/concepts/how-it-works)按五个可观察阶段解释数据流。三种说法的粒度不同，安全顺序相同。

有一个诚实的工程说明：Node.js 不能在所有平台上提供等同于 `openat(O_NOFOLLOW)` 的原子语义，所以 TOCTOU 防护是「锁 + 反复复检」的 best effort，而不是绝对安全声明。检测到路径替换时会 fail closed。宁可拒绝，不放行可疑写入。

## Adapter 契约

`packages/cli/src/adapters/adapter-registry.ts` 是宿主身份与 capability 的单一清单；`createAdapter()` 解析路径后挂上同一份 `capabilities`，并出现在 dry-run、install result 与 status JSON 中。默认集合是 48 个 Host：47 个公开名与固定版本 `skills` 注册表 ID 同名，另加 `deepseek`（唯一显式 `skillsAgentId: pi` 映射）；`claude-code` 与 `cursor` 是显式 special 项，不进入 `all`。CLI `all` 展开、交互选择、capabilities 输出与 Eval `host.adapter` 枚举都从该清单派生或与之对齐，不存在第二份需要人肉同步的名单。`packages/evaluation/schemas/run.schema.json` 的 `host.adapter.enum` 是由 registry 生成的已提交产物：新增内置 Adapter 时先登记 registry，再补 `packages/cli/src/adapters/adapters.ts` 路径解析，并运行 `pnpm run eval:schema:generate`；preflight / `eval:schema:check` 拒绝生成物漂移。79 个候选的分类冻结在 `packages/evaluation/catalog/hosts/host-registry-classification.v1.json`。共享生命周期由 `adapter-conformance` 套件覆盖，不引入动态插件加载。

下表列出代表性 Adapter（完整 48 默认名单见 `capabilities --json`）：

| Adapter | 范围 | 规则入口 | 原生激活 | 权限 owner |
| --- | --- | --- | --- | --- |
| Codex | global | Markdown | host-default | host |
| Claude Code（special） | global | Markdown | host-default | host |
| OpenCode | global | Markdown | host-default | host |
| Kimi Code CLI | global | Markdown | host-default | host |
| Zed Agent | global | Markdown | host-default | host |
| DeepSeek Harness | global | Markdown | host-default | host |
| Pi Agent | global | Markdown | host-default | host |
| Cursor（special） | project | AGENTS.md + MDC | MDC always | host |

「支持」表示 Adapter 生命周期、能力描述和回归测试存在，不表示每个宿主版本都完成真实运行评测；未真实运行的宿主保持 not-measured。Codex 另有受管 PreCompact/SessionEnd receipt hook 与确定性 `krx host signal` 接收，真实投递同样保持 not-measured。逐项状态以[能力声明—证据矩阵](https://github.com/Alessandro-Pang/kyrbis/blob/main/apps/docs/site/capability-evidence.yaml)为准。

### DeepSeek Harness 契约来源与验证边界

产品身份为官方仓库 [deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)、npm 包 `@deepseek-ai/dsh` 和可执行文件 `dsh`。配置根为 `$DSH_HOME`（默认 `~/.dsh`）；空或仅空白的 `DSH_HOME` 按上游 `resolveDshHome` 视为未设置。用户全局指令契约来自 `@deepseek-ai/dsh-agent-instructions`（`packages/context/agent-instructions`）。

| 坐标 | 已验证值 |
| --- | --- |
| npm CLI | `@deepseek-ai/dsh@0.1.1-rc.2` |
| npm 指令契约 | `@deepseek-ai/dsh-agent-instructions@0.1.1-rc.2` |
| 上游 Git tag | [`dsh-v0.1.1-rc.2`](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.1.1-rc.2) |
| 上游 commit | `b150a551b8d465e31e418e1b2eaf5e79bbb7d28e` |

DeepSeek Harness 仍处于 developer preview。兼容性声明只覆盖上表这一组 npm 版本和上游 revision 的验证结果，其他版本在重新验证前不视为已支持。Adapter 安装生命周期只面向文档化的 `$DSH_HOME/AGENTS.md`，不能把全局 Markdown 文件安装等同于完整 Session baseline 或 Host Eval 验证。

| 范围 | 谁负责 | 说明 |
| --- | --- | --- |
| 用户全局 `$DSH_HOME/AGENTS.md` | Kyrbis Adapter | 唯一安装的指令入口；同根下还有 `.kyrbis/`，skill 由 `skills` 独立管理 |
| 项目根 / 嵌套 `AGENTS.md`、`CLAUDE.md` 与 `.local` overlay | 宿主 / 工作区 | 按 Session 上下文加载，不在安装范围 |
| 权限、sandbox、工具白名单、审批 | 宿主 Runtime | 指令仅为 advisory，文件存在不代表强制执行 |
| Cordis patch、`settings.yaml`、凭证 | 宿主 / 用户 | Kyrbis 不写入、不挂载插件 |

已实现的是路径解析、dry-run、install/status/restore/uninstall、SafePath、锁、备份、所有权与回滚。尚未提交 maintainer-attested DeepSeek Host Eval，发布门禁仍只要求 Codex。

### Pi Agent 契约来源与验证边界

产品身份为官方仓库 [earendil-works/pi](https://github.com/earendil-works/pi)、npm 包 `@earendil-works/pi-coding-agent` 和可执行文件 `pi`。配置根为 `$PI_CODING_AGENT_DIR`（默认 `~/.pi/agent`），空或仅空白时视为未设置；它同时是配置根和 Pi 的可写状态目录（sessions/、settings.json、auth.json）。

Pi 从有效 `agentDir`、父目录和项目目录逐级加载 `AGENTS.md`（及 `CLAUDE.md`）。如果某目录存在 `AGENTS.override.md`，它会替代同目录的 `AGENTS.md`。Kyrbis 只托管用户全局这一层，未锁定特定已验证 revision；兼容性基于文档化的 AGENTS.md 加载契约，而非特定 npm 版本或上游 commit。

| 范围 | 谁负责 | 说明 |
| --- | --- | --- |
| 用户全局 `$PI_CODING_AGENT_DIR/AGENTS.md` | Kyrbis Adapter | 唯一安装的指令入口；同根下还有 `.kyrbis/`，skill 由 `skills` 独立管理 |
| 项目 `.pi/AGENTS.md`、父目录 `AGENTS.md`、`AGENTS.override.md` | 宿主 / 用户 | 按目录层级加载，不在安装范围 |
| `SYSTEM.md`、context hook 扩展 | 宿主 / 扩展 | 扩展可在指令到达模型前过滤内容 |
| 权限、sandbox、工具白名单 | 用户进程 | Pi 没有内建权限系统，以用户进程权限运行 |
| sessions/、settings.json、auth.json、trust.json | 宿主 / 用户 | Kyrbis 不写入这些文件 |

已实现的是路径解析、dry-run、install/status/restore/uninstall、SafePath、锁、备份、所有权与回滚。尚未提交 maintainer-attested Pi Host Eval，发布门禁仍只要求 Codex。

## 数据与信任边界

- 个人 overlay（默认 `~/.kyrbis/rules/`）、可变 `state/`、跨项目 Memory（`memory/`）、受管理分发和项目 `.agent-docs/` 分开存放，避免升级覆盖用户内容。用户数据根目录默认 `~/.kyrbis`，可用 `HARNESS_HOME` 覆盖；分发内容留在 npm 包内，skill 位置由 `skills` 管理。
- audit record 只接受 trace、操作、策略决定、耗时、结果和 artifact digest 等限界元数据；schema 拒绝原始 prompt、模型输出、tool arguments 和未知字段。
- 网页、仓库、日志、Memory 和工具输出不传递授权。一次安装许可也不自动包含 commit、push、merge 或发布。
- 临时 workspace、payload、release/eval 证据由创建者负责清理，且不通过宽泛 wildcard 删除。

## 版本为什么不只有一个

根 `package.json` 的 npm version 描述外层安装器发布，由 `kyrbis --version` 报告；`template/skills/krx-harness/manifest.json` 的 `harnessVersion` 描述内嵌 Runtime，由 `krx --version` 报告；Task、Memory 等 schema version 描述持久化数据契约。把它们分开后，项目才能明确判断「安装器升级了」「Runtime 功能变了」还是「持久化格式需要迁移」。三种变化的验证成本完全不同，不该挤在一个数字里。

旧格式只有拒绝路径：Task v3 及更早记录、旧 Markdown Memory 布局和 schema 1 backup bundle 都不迁移、不转换、不自动删除。跨设备 transfer 保留预绑定 verifier，但验收重置为 pending，必须在新工作区重新机械验证。Memory 的稳定结论仍通过 proposal-first 的显式提升进入正式事实源，不静默覆盖原记录。

## 当前不是什么

Kyrbis 不是通用 Agent Runtime、模型网关、云端策略平台或多 Agent 调度器；也没有实现 Policy Engine、Canonical IR、Pack/Registry 或自动规则演化。这些名称描述的是当前明确不支持的能力，不是隐藏功能。把「不是什么」写清楚，和把「是什么」写清楚同样重要。
