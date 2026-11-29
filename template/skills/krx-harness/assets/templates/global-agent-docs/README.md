---
title: Global Agent Memory
description: 跨项目个人记忆协议与入口。
type: agent-memory-index
memory-kind: index
status: active
owners:
  - |-
    {{HARNESS_OWNER}}
created: "{{DATE}}"
updated: "{{DATE}}"
project: global
tags: ["agent-memory", "cross-project"]
scope:
  - |-
    {{HARNESS_REPOSITORY_ROOT}}
source-refs: []
source-of-truth: false
schema-version: 1
---

# Global Agent Memory

全局 Memory root 使用 schema 2 受管布局：SQLite 元数据 + Markdown 正文；Core 是派生投影，当前画像在
`profile_entries`。本文件只是协议说明，不是全局规则或项目事实源。

- 稳定工作规则放宿主加载的 instruction file 与 skill `krx-harness` 的 `docs/`。
- 项目事实放各仓库 `docs/`、代码、测试和 ADR。
- 单仓输入、交接和工作状态放该项目的中央 Memory（可选投影为 `.agent-docs/`）。
- 跨多个仓库复用的经历和提炼发现可带来源进入 global shared memory。
- 旧约定「用户偏好和身份只写入 `profile.md`」已废止：当前画像只在 `profile_entries`，同一维度原位更新，
  不追加冲突条目；含 `profile.md`/`core.md` 的旧布局直接拒绝，不迁移、不删除。
- 宿主原生 memory 只作为待核对线索，不作为第二份当前画像，也不手工编辑其生成状态。

用 `krx bootstrap` 获取有界启动摘要与推荐，再按 `memory:` 引用读取需要的正文；禁止默认读取整根。
