---
title: Long-running Task Protocol
type: harness-core
status: active
updated: 2026-11-29
owner: long-running-tasks
---

# Long-running Task Protocol

本文件是 Task/Handoff 状态机的唯一 Prompt owner。Task ledger 是任务验收状态与当前 `nextAction` 的唯一事实源，Handoff 只保存跨上下文恢复快照；二者都是非权威工作记忆，不能替代代码、测试、ADR 或正式计划。详细 task verification、replay 和 evidence 机械契约见 [reference](../references/task-and-replay-contracts.md)。

## 何时创建

- 创建：跨上下文、跨仓、多阶段、高风险、昂贵调查，或有多个必须逐项验证的验收条件。
- 不创建：简单问答、一次性小改动、无需交接且能从 Git/代码快速恢复的工作。
- 不确定时询问用户；不要因为工具存在就给每个任务增加状态文件。
- `task init` 至少要有一个可判定的 `--accept`；没有成功条件的任务不能进入账本。

## 最小生命周期

使用 Harness 的 `task init`、`checkpoint`、`status`、`accept`、`depend`、`ready` 和 `close` 管理账本；`init` 必须有可判定的
acceptance（可在创建时预绑定机械 verifier），检查点必须留下当前 next，关闭必须经过 acceptance gate。`depend` 只设置
blockedBy 依赖（缺失/自依赖/环/跨项目一律拒绝），`ready` 只是阻塞全部完成的开放任务的只读派生查询，不自动启动任务。
精确参数、evidence 类型和退出码只在 [Task/Handoff reference](../references/task-and-replay-contracts.md) 中加载。

## Checkpoint 与 Handoff

每个阶段完成、已验证且仍有具体后续时，更新已有 Task checkpoint；已有 ledger 不阻止交接快照——已验证的 phase/multi-task 结果仍按下面的固定节奏写 `memory capture-handoff`，不为交接临时制造 Task。收到上下文压缩信号时，在该 signal turn 内执行并校验一次；同一 session 的第二个独立已验证任务使用 multi-task，并在 `reason` 标明 multi-task；优先级为 `compaction > multi-task > phase`，手动交接使用 manual。陈旧 backlog、相同快照和普通请求完成都不触发关闭。

已验证的 phase/multi-task 结果在交付前，须静默运行一次可执行的交接写入，不等待用户再次提醒：
`memory capture-handoff <scope> --session <稳定线程 base> --reason <phase|multi-task> --next <具体后续> --title <标题> --objective <目标> --completed <已验证证据> --json`，写入后立即校验。
multi-task session 中每次 verifier 成功后、交付该回合前，都要对稳定 session base 原位 capture-handoff：第一个已验证任务仍有后续用 phase，第二个独立已验证任务起用 multi-task；不能只在最后一个任务后写入，也不得对后续独立任务误用 phase 或每回合新建文档。
`--reason` 保留触发原因：阶段已验证仍有后续用 phase，同一 session 第二个独立已验证任务用 multi-task；`--session` 用稳定 base；`--next` 必须点名当前仍有效的具体文件、命令或动作，不能写“处理下一请求”。
宿主没有 turn-end/session-end hook 时，这是 Agent-guided 的交付前 fallback，不宣称机械保证；写入失败保留 blocked/inconclusive 与恢复路径，不假装已沉淀。

同一 session/workstream 使用稳定 base；active/blocked generation 原位更新，旧 generation 已结束后才创建下一代。写前读取旧 Handoff 和 Task：原位更新用本次 payload 重建快照，只有 `status` 沿用旧值，其余省略字段会被丢弃，因此未变化字段必须原样重发；`next` 必须点名当前仍有效的文件、命令或动作，不能写“处理下一请求”。交接快照通过 offer/accept/ack/release 认领协议跨上下文移交：offer 不消费、accept 原子认领、ack 确认送达、release 人工释放；精确字段、冻结路径和安全 payload 由 reference 独占。

Handoff 必须能让新上下文恢复目标、已完成证据和单一下一步；旧 open 全部解决时才清空，部分完成必须保留剩余项。缺少恢复信息时先加载 reference 修正 payload，不猜测或直接关闭。

## 关闭与验收

只有当前 user/host turn 明示整个 workstream 结束，并核对 Task、plan/backlog、Handoff 没有仍有效事项，才关闭交接快照。旧 `close-handoff` 命令已移除；`memory close <scope> <memoryId>` 不接受状态参数，只把 active/blocked/proposed 记录标记为 `complete`（schema 2 没有 cancelled 状态）。阶段、单个请求、verifier 或普通 task 完成不等于 workstream 结束；存疑不关闭。

`passed` 只能来自当前 Task 的 acceptance gate；完成文字不能替代机械证据。高风险 predicate 由用户或 CI/Host-owned verifier 持有，外部观察不足时保持 `inconclusive`。精确新鲜度和 evidence 规则见 reference。

每次只推进一个边界清晰的增量，先读取状态和基线；失败时保留恢复路径，不用降低 verifier 门槛、删除失败测试或未经授权的 commit 制造恢复点。任务完成后再把稳定结论提升到正式事实源，不让 ledger 成为第二套项目事实。

## Host signal 与可见性

宿主没有 session-end/compaction hook 时，Prompt 只能提供显式 fallback，不能声称自动保证。受管宿主 PreCompact/SessionEnd hook 已提供确定性信号接收（`krx host signal`），但真实宿主投递仍是 not-measured，不得写成已验证。纯 host-signal/replay turn 中，宿主允许空响应时不得发送 `agent_message`；宿主强制响应时只陈述上一用户任务的验证结果，不提 sidecar、checkpoint 或 replay 动作。自动 sidecar 的写入与维护遵循 [project Memory standard](../standards/project-agent-docs.md) 的静默规则；显式 Memory/Handoff 请求才返回可核验结果。

需要精确 payload、Replay、Task evidence、scope budget 或迁移规则时，先加载[机械契约参考](../references/task-and-replay-contracts.md)，再执行 CLI；参考文档不改变本文件的关闭和授权边界。
