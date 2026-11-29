---
title: Project Task Store
description: 项目 Task 工作状态的协议与渐进读取入口。
type: agent-memory-index
memory-kind: index
status: active
owners:
  - |-
    {{HARNESS_OWNER}}
created: "{{DATE}}"
updated: "{{DATE}}"
project: |-
  {{PROJECT_KEY}}
tags: ["task-store"]
scope: ["tasks"]
source-refs: []
source-of-truth: false
schema-version: 1
---

# Project Task Store

本目录是中央 project store 内独立的 Task v4 根：`working/<taskId>/task.json` 保存结构化账本，
`progress.md` 保存检查点叙事。它不属于 Memory：schema 2 Memory root（SQLite 元数据 + Markdown 正文）
在旁边独立存放，Task 不写入 Memory DB。

- 正式事实与决策：写入 `docs/`、ADR、代码、测试或 schema。
- 目标、验收、检查点与下一步：经 `task init/checkpoint/accept/verify/close` 写入账本。
- 依赖与就绪：`task depend` 设置 blockedBy，`task ready` 只读查询，不自动启动。
- 旧 ledger（schemaVersion 3 及更早）直接拒绝，不迁移、不删除。

先用 `krx task status --project <path> --json` 或 `krx bootstrap` 摘要定位当前任务，再按需读取单个账本；
禁止默认读取整根。跨上下文恢复快照属于 Memory 的 handoff，经 `memory offer-handoff/accept-handoff` 认领。
