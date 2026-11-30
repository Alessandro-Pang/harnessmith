---
title: ADR-0003：Durable Memory 选择性同步契约
description: 在阶段2单向备份之上定义 durable Memory 的入站 staging、冲突和 apply 边界，不同步活跃工作状态
owner: maintainers
updated: 2026-11-30
---

# ADR-0003：Durable Memory 选择性同步契约

> 状态：已实施；本地 bundle 的 staging、proposal、冲突矩阵与 apply 已通过定向验证。文中的 legacy 布局分支已由 ADR-0005 退役，当前只保留单一中央项目 Memory 布局。

## 1. 决策

阶段 4 采用“出站单向 backup + 入站 proposal-first durable apply”，不实现多主实时收敛：

- 出站继续由 `backup run` 上传不可变 bundle；
- 入站先物化到设备本地 staging，校验后生成 proposal；
- 只有同一 `--proposal <id> --yes` 才能在 Memory owning lock 内 apply；
- active Task、Handoff、原始 inputs/sessions/evidence、当前 core 活跃区域和旧验收 evidence 永不同步；
- 远端删除不删除本地，本地删除不自动复活；重命名不自动传播；
- 不采用 CRDT、`newer-wins`、force push、`-X ours/theirs` 或标量 LWW。

## 2. Durable allowlist

首版仅允许 `distilled/` 下的 typed durable Memory：

- `type: analytical-finding` 且带有效 `finding-digest`；
- `type: operational-experience` 且带有效 `experience-digest`；
- `memory-kind: distilled`、`source-of-truth: false`；
- `status: active`，或带合法 `superseded-by` 的 `superseded`；
- 不接受 `current-state`、`recovery-state`、workstream 绑定或过期文档；
- 项目身份、路径 NFC/portable、UTF-8、secret、大小写碰撞和总预算全部复检。

`finding-digest` / `experience-digest` 是跨路径身份。相同身份出现在不同路径且正文不同，属于 `identity-duplicate` 冲突，不能生成第二份文档。首版不接受未 typed 的手工 distilled 文档。

## 3. Proposal 与 staging

Staging 位于 per-device state，不在项目 Memory 或 central store 内：

```text
<stateRoot>/project-backup/sync/
├── staging/<proposalId>/
├── pre-images/<proposalId>/
└── journal/<proposalId>.json
```

Proposal 绑定：projectId、storeId、workspaceId、provider、remote revision、stagingDigest、base entries、本地目标 digest、资源动作、冲突和 expiresOn。apply 必须在锁内重新计算这些身份；任何漂移均为 stale/conflict。

Proposal 预算：序列化后的 proposal 不得超过 1 MiB，与 staging proposal 的读取预算完全一致；durable 资源数量上限为 512（按 schema 每条目约 0.5–2 KiB 推导的前置守卫，实测序列化大小仍是权威检查）。超限在 plan 阶段以 `sync-budget-exceeded` 冲突或明确的预算错误拒绝，绝不允许先 stage 成功、apply 时又读不出。durable 总字节预算仍为 16 MiB。

远端内容不得直接 checkout 到活跃 Memory。网络 fetch 在 Memory 锁外完成，staging 通过路径、类型、digest、schema、关系、secret 和预算检查后才能进入 apply。

## 4. 冲突矩阵

| 本地 | 远端 | base | 结果 |
| --- | --- | --- | --- |
| 不存在 | 存在 | 无 | create |
| 内容相同 | 存在 | 任意 | already-present |
| 本地未登记且不同 | 存在 | 无 | conflict: local-untracked |
| 本地等于 base | 远端变化 | 有 | update-fast-forward |
| 远端等于 base | 本地变化 | 有 | local-ahead，不覆盖 |
| 双方都变化且不同 | 存在 | 有 | conflict: both-changed |
| 本地缺失 | 远端存在 | 有 | conflict: local-deleted |
| 远端缺失 | 本地存在 | 有 | conflict: remote-deleted，不删除本地 |

任何冲突阻止该项目的整个 apply，保留 staging、pre-image 和双方 digest。其他项目不受全局锁或全局 diverged 状态影响。

## 5. Apply 与 core

- apply 只构造 allowlist 内 entries，并通过一次 `writeValidated` 提交；
- 写入前保存精确 pre-image（目标内容字节与旧 sync base），失败按现有事务回滚；
- 默认不修改 `core.md`。同步成功只更新设备本地 sync base/journal，不注入 active Task 或 workspace core；
- 独立 verifier 以事务初始化前的内容为基线，复核目标 digest、非 allowlist 文件未变和 Memory root 有效；已有 legacy ignore 不得被同步无提示修改；
- journal 区分 pending、conflict、validation-failed、partially-applied、rollback-incomplete 和 complete；
- durable commit 成功后的 base/binding/complete-journal 写入属于 finalization：失败标 partially-applied（journal 不可写时保留 pending 并如实报错），不回滚已提交内容之下的 root 初始化；同一 proposal 可重试，重试先从 staging 复证已应用内容再补齐 finalization，内容漂移则 fail closed 并保留 pre-image 恢复路径。

## 6. 验收

- allowlist 外的 Task、Handoff、core、evidence 和原始历史不能进入 apply；
- create、fast-forward、already-present、local-ahead 与全部冲突均有回归测试；
- staging digest、身份重复、路径碰撞、非法文件、secret 和目标 drift 全部 fail closed；
- 本地与远端删除互不传播；
- central 与 legacy 使用同一 context，项目之间无共享可写 manifest 或全局同步锁；
- preflight、coverage、docs、pack 与打包 Runtime 的本地 fixture 验证通过，不发生真实远端写入。
