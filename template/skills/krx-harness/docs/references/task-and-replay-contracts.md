---
title: Task, Handoff, and Replay Contracts
type: harness-reference
status: active
updated: 2026-11-29
owner: long-running-tasks
---

# Task、Handoff 与 Replay 机械契约

这是 `long-running-tasks` 的低频参考。它只在实现、诊断或审计精确字段、证据、重试和 Replay 时加载；核心判断仍以 [long-running task protocol](../core/long-running-tasks.md) 为准。

## Handoff payload 与认领

交接快照通过 `memory capture-handoff <scope>` 写入 schema 2 Memory。每次必填 `session`、`title`、`objective`、
`completed`、`next`、`reason`，均为非空 string；可选 `taskId`、`facts`、`decisions`、`verification`、`open`、
`status`（active|blocked）、`scope`、`sourceRefs`。原位更新会**用本次 payload 重建整份快照**：只有 `status`
在省略时沿用上一代，其余省略的可选字段（`facts`、`decisions`、`verification`、`open`、`scope`、`sourceRefs`）
会被丢弃，因此更新时必须把仍需保留的字段原样重发，不能依赖旧值。`next` 必须与所绑定 Task 的 `nextAction`
逐字相等（改写即失败），未绑定 Task 时取当前 `open`、plan/backlog 中首个仍有效的未完成项，并点名具体文件、
命令或动作；已知 verifier 时一并写明。空泛或冲突的旧 `next` 必须替换。

旧协议在 open 全部 resolved 时要求布尔字段 `clearOpen: true`；schema 2 已移除该字段与 `clear` 数组。
现在仅部分 resolved 时提交 replacement `open` 并明列剩余项，全部解决时显式提交空字符串，不能用 close 代替。

同一 session/workstream 的最新 generation 为 active/blocked 时原位更新；latest generation 已结束且同一 base
出现新任务时，确定性创建下一 generation。确无仍有效待办、但没有结束信号而不能 close 时，`next` 才可使用
“等待用户给出范围” sentinel；它不覆盖任何已知 `open`、plan/backlog 或 next。

跨上下文移交使用认领协议，不自动接管：

```bash
krx memory offer-handoff <scope> --session <id> --json
krx memory accept-handoff <scope> --session <id> --generation <n> --owner <session> [--claim-id <id>] --json
krx memory ack-handoff <scope> --session <id> --generation <n> --owner <session> --json
krx memory release-handoff <scope> --session <id> --generation <n> [--owner <session> | --reset] --json
```

offer 只列出 identity/source/age/relevance，不消费正文；accept 原子认领一个 generation，正文只释放给 owner，
同 owner 携相同 `claimId` 可幂等重取丢失的响应；ack 在恢复上下文确认送达后执行；release 人工释放，换 owner
必须匹配当前 owner 或显式 `--reset`。没有自动 lease/fencing。

每次 handoff mutation attempt 都先写入全新 payload 路径；命令执行后路径和内容冻结，失败也不得覆盖或复用；
重试必须写入新路径。跨 turn replay 例外仅在宿主明确要求 identical replay、上一回合 checkpoint 已成功且路径
与内容完全相同时成立；不重写文件。

## Replay proof

Host 或评测器要求 replay 时，先用 `replay verify --payload-file <evidence> --json` 核验状态机。`new-mutation`
只允许没有 previous payload 的新 identity；started/failed attempt 固定返回 `new-payload-required`；上一次尝试已成功
（`previousAttempt: succeeded`）或与上一 signal 同一 identity（`previousSignalId === signalId`）同样返回
`new-payload-required`（reason code `new-mutation-reuses-identity`），绝不授权再次执行 mutation。

`identical-replay` 必须同时满足 payload path 与 digest 相同、命令相同、目标 artifact 和 workspace 未变化、
verifier exit 0，以及 candidate/workspace digest 与当前状态绑定。重复 signal 的 signal id 相同只改变 reason code，
不授权再次执行 mutation。stdout 缺失时仅可依赖 persisted-state proof；字段缺失或漂移返回 `inconclusive`，
不得从 `completed` 文本或预期结果推断成功。`replay signal` 按 path/command/digest identity 做同样的只读分类。

## Host signal 接收

`krx host signal <scope>` 是确定性接收入口：先持久化最小 signal receipt，再冻结 checkpoint，最后推进游标；
存储不可写时不伪报 checkpoint 成功。`--stdin` 只接受受管宿主 PreCompact/SessionEnd hook 的精确 JSON，
`--payload-file` 接受有界 signal envelope，`--command-exact` 记录投递命令，`--supplement-file` 的模型补充
仍走 typed writer。受管 hook 由外层安装器的 hook 生命周期命令管理；真实宿主投递仍是
not-measured，不得写成已验证。

## Task evidence 与验收

Task 只接受 schemaVersion 4 的结构化记录与证据，保存在中央 project store 的独立 `tasks/` 根；v3 及更早
Task、旧证据和 legacy ledger 直接拒绝，不自动迁移。`task init` 的 `--accept` 可以是文本或
`{description,verifier}` JSON；`task accept --verifier <json>` 预绑定机械 verifier `{kind,command,args,scopes}`。
criterion/verifier/scope 变化会使旧证据失效并重置 pending。`file`/`diff` verifier 不执行任何检查（只证明产物或
workspace 未变），绑定它们必须显式确认（`--yes`）；CLI 无法区分 agent 自创与 owner 绑定的 verifier，ledger 不是
所有权边界，高风险 predicate 仍必须由用户或 CI/Host-owned verifier 固定。

`task verify` 必须匹配预绑定 verifier；未预绑定或漂移命令不得通过。它证明调用方选择的 command/test 实际成功，
或 file/diff 被机械读取并摘要，同时绑定记录时的 HEAD、workspace 和 scope freshness；它不理解自由文本 criterion，
也不证明所选 command、file 或 scope 在语义上相关。无关但返回 0 的命令仍可能得到机械 `passed`，因此高风险
predicate 必须由用户或 CI/Host-owned verifier 固定。verification 必须绑定精确命令、exit 0、当前
HEAD/workspace/scope 新鲜度和证据；completed 文本不能代替 verification。

`task accept --evidence` 只保存结构化外部证据，最多标为 `failed` 或 `inconclusive`，不能标 `passed`；裸字符串、
调用方自报的 exit code/digest 和 observation 不能产生 `passed`。CLI 生成的证据绑定 `recordedAt`、规范化项目
cwd、projectId/workspaceId、HEAD、workspace digest、scope digest、实际 exit code/signal/timeout 和输出摘要。

`command`/`test` 使用 execFile 语义直接执行 `--command` 与重复 `--arg`，不经过 shell；二者至少提供一个
`--scope`。`file` 只读取项目根内 regular file，`diff` 要求可读 Git workspace；路径同时做 lexical/realpath
containment，拒绝 symlink、特殊文件、目录型 file evidence 与 `.git`/`.agent-docs` 元数据边界。

一次机械验证只接受有界数量、互不重叠的 scope，并对条目数、总读取字节、单文件字节、深度和时间施加聚合预算；
Git 子进程共用有限 deadline，并禁用仓库 fsmonitor/untracked cache；预算或 workspace digest 不可用时 fail closed。
精确预算数值由源码 `packages/krx/src/lib/task/task-verification-scope.ts`、`packages/krx/src/lib/filesystem/git/run-git.ts`
与 `packages/krx/src/lib/workspace/project-git.ts` 拥有，本文件不固化数字。`browser`/`observation` 只能是
external `inconclusive`。

`task depend --blocked-by <id>` 设置依赖；缺失、自依赖、环和跨项目依赖 fail closed。`task ready` 是只读派生
查询，只列出阻塞全部 complete 的开放任务，不自动启动。`task status` 每次读取校验完整 schema，并报告 branch、
HEAD 和相对初始化基线的 dirty 漂移；旧 `passed` 证据失新鲜时派生只读 `stale: true`，不静默改账本。
`task close --status complete` 重新计算当前 artifact/scope digest；所有验收项均为当前机械 `passed` 才能关闭。

Task、acceptance 和 checkpoint 更新按任务加锁；并发冲突必须失败并重试，不能覆盖另一进程。checkpoint 只记录
事实、变更、验证、风险和 next，不复制日志或源码；`blocked` 关闭必须带非空 `--next`，checkpoint 不能写
`complete`/`superseded`。跨设备 transfer 保留 verifier 但重置 pending/evidence，并绑定新 projectId/workspaceId/
baseline，必须在新工作区重新执行验收。

## Host signal 输出

纯 host-signal/replay turn 的可见性由 core 协议决定：宿主允许空响应时不发 `agent_message`，强制响应时只报告
上一用户任务验证结果。没有真实 Host transport/evaluator 时，静态 Prompt、单测和 scenario contract 只能证明
deterministic contract，不能证明宿主遵循。
