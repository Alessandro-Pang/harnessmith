---
name: krx-harness
description: 个人 coding-agent Harness（Kyrbis 分发）。当用户要修改/实现代码或配置、排查故障/修 bug/分析 CI 失败、评审/review、做方案/技术选型/调研、理解代码库/梳理架构、验证/验收/证明结论、发布/迁移/远端写操作、写 commit/分支等 Git 操作、推进跨会话长任务与交接、记录或查询项目/全局 Memory、更新用户画像、查 Repository Map，或需要 Harness CLI（bootstrap、route、search、task、memory、health、validate）时使用。Personal coding-agent harness. Use for change, diagnose/debug/CI failure, review, research/design, understand/map a codebase, verify/accept, release/migration/external writes, Git conventions, long-running task checkpoints and handoffs, project or global Memory capture, user-profile updates, Repository Map lookups, or the bundled Harness CLI. Loads only the documents the deterministic router selects; grants no permissions and does not replace host or project rules.
license: MIT
compatibility: Host-neutral. Requires Node.js 22.20 or newer and `krx` on PATH (registered by the `kyrbis` npm package).
metadata:
  owner: kyrbis
  layout: skills/krx-harness
---

# KRX Harness

这是 Kyrbis 分发的个人 Harness：宿主中立的工作协议、按任务路由的规则文档和自包含的 Harness CLI。
授权边界、会话启动顺序和回合结束前的 Memory 沉淀由宿主的 always-on 入口（`AGENTS.md` 或宿主等价文件）约束；
本 skill 是发现层：说明目录、CLI 和协议，不扩权、不改变宿主权限模型，也不替代项目自己的规则和事实源。
下文 `<krx>` 指 `krx` 命令（npm 包 `kyrbis` 注册的 Runtime 入口）。

## 唯一入口命令

如果你没有拿到 always-on 入口（子代理、无规则文件的宿主），先运行与入口完全相同的一条命令，再按输出行动：

```bash
<krx> bootstrap --project <absolute-project-root> --detail brief --json "<用户当前原文>"
```

- `route.load`：按顺序读取的文档绝对路径（execution loop → primary playbook → required topics → topics → reasoning modes）。
- `route.ask` 非空：停止并向用户提问，不猜 intent；question 不可用/失败/超时或被 denied/cancelled 时保持 blocked/inconclusive 并给出 nextAction，不 act（含 tools 与 capture/sidecar）（见 `docs/core/tool-routing.md`）。
- `memoryRecommendations[].reference`：只加载这些命中正文；`truncated`/`inconclusive` 不等于不存在。

## 目录

| 路径 | 内容 | 何时读取 |
| --- | --- | --- |
| 全局 `krx` | 与 skill 同包（npm 包 `kyrbis`）随包发布的自包含 Runtime 入口；`krx --version` 报告 Runtime harnessVersion，npm 包版本由 `kyrbis --version` 报告 | bootstrap、route、search、task、memory、tools、health、validate |
| `docs/README.md` | 快速路由表、目录职责和加载层级 | 需要人工挑选文档，或核对路由结果时 |
| `docs/core/` | 跨任务稳定原则：operating model、execution loop、tool routing、safety、Git、长任务 | 路由返回 `topics` 命中时 |
| `docs/playbooks/` | 七类任务动作的执行流程 | 路由返回 `primaryPlaybook` 时 |
| `docs/references/` | CLI/Memory/Task/Repository Map 契约、reasoning modes、prompt 示例 | 路由或诊断明确需要时 |
| `docs/standards/` | 项目 `AGENTS.md`、`.agent-docs/`、用户画像的设计标准 | 新建或精简这些文件时 |
| `assets/templates/` | 个人 overlay、项目入口与独立 Task store 的 README/core 工作态路由模板 | 由安装器与 `init`/`task init` 使用，不直接加载 |
| `assets/schemas/` | Task、Replay、Repository Map、Memory promotion、Tool Inventory 的 JSON Schema | 校验或调试数据时 |

不要整体加载 `docs/`；路由和检索只决定发现，不授予权限。

## 路由协议（bootstrap 内部执行；重路由或诊断时单独调用）

1. 路由查询保留用户当前原文，不得改写，以便命中遗漏验收、未来默认、仍有后续或 host-signal 等信号。
   重路由时运行 `<krx> route --intent <intent> --json "<用户当前原文>"`；intent 取值为 change、diagnose、review、
   research-and-design、understand-and-map、verify-and-accept、release-and-external；无法判定时向用户提问，不猜。
   同线程明确续作（"Now do the same for <object>"/"现在对 <object> 做同样的处理"）加 `--continue-from <上一回合 intent>` 重跑 bootstrap/route，可验证地继承上文意图与验收；模糊请求不得继承，仍按 unmatched 提问。
2. 先读 `primaryPlaybook` 与 `docs/core/execution-loop.md`，再加载全部由路由返回的 `requiredTopics` 和 `topics`（各自最多四个）；
   `references` 最多两个，`reasoningModes` 最多两个。报告含 `reasoningModes` 时读取
   `docs/references/reasoning-modes.md` 对应章节并按步骤执行。
3. `omittedRequiredTopics` 非空即停止并报告（当前 manifest 只有一个 required owner，因此该分支是保留位）；`omittedTopics` 只是延迟候选；`unmatched` 或歧义时停止并提问。
   references 仅按 owner 按需加载。
4. 本地 Harness Memory/画像控制不是宿主产品设置：此范围不加载产品文档、其他 skill 或 web，其余按路由结果加载。
5. 初始路由后出现 sidecar 候选（记忆/交接/画像）时，先动态加载对应 owner：`docs/standards/project-agent-docs.md`、
   `docs/core/long-running-tasks.md`、`docs/standards/user-profile-memory.md`；可用 `<krx> route --json "<候选主题原文>"` 有界重路由，
   只读返回的 owner 路径，不整体加载 `docs/`。

## Memory 与长任务

- 回合结束前的沉淀判定、typed writer 管线与可见性由 `docs/standards/project-agent-docs.md` 唯一 owner；Task/Handoff 状态机由
  `docs/core/long-running-tasks.md` 独占；用户画像由 `docs/standards/user-profile-memory.md` 独占。本文件只保留摘要指针，不复制协议。
- 沉淀入口命令：`<krx> memory capture`、`<krx> memory capture-handoff`、`<krx> memory reconcile-profile`；资格、管线与结果状态只按上述 owner 执行。
- 命令、参数、退出码和 payload 以 `<krx> --help` 及子命令 `--help` 为准；契约细节按 owner 读取
  `docs/references/cli-contracts.md`。

## 位置

- 个人 overlay：`{{HARNESS_PERSONAL_HOME}}/`（用户所有，安装器只补骨架）。
- 跨项目 Memory 与用户画像：`{{HARNESS_MEMORY_HOME}}/`。
- 项目 Memory：中央 `projectMemoryStore`（默认 `~/.kyrbis/project-memory`，可用 `HARNESS_PROJECT_MEMORY_STORE` 覆盖）。
  `init`/`project init` 只在其中创建 schema 2 受管 SQLite/Markdown 布局（`projects/<projectId>/agent-docs`，非权威），
  不生成 checkout Markdown 事实源；仓库内 `.agent-docs/` 仅是可选的受控 projection 符号链接，指向该中央根，不是事实源。
  独立 Task v4 store 位于同级 `projects/<projectId>/tasks`，由 `task init` 创建，绝不写入 Memory 布局或 Memory DB。
- 可变运行状态：`{{HARNESS_STATE_HOME}}/`（默认 `~/.kyrbis/state`），升级时保留，不参与完整性校验。
