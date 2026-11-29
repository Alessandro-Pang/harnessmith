---
title: Task Work-State Core
description: 当前活跃任务与高价值工作状态的名称级入口。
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
scope: []
source-refs: []
source-of-truth: false
schema-version: 1
---

# Task Work-State Core

只列当前活跃任务和高价值入口，不复制账本正文；本文件属于 Task 根，不是 Memory 事实源。

## Active Work

- <何时读取、能回答什么；创建后补充 task 引用>

## Blocked / Waiting

- <阻塞原因与下一步；创建后补充 task 引用>

## Recent Checkpoints

- <最近验证结果与未完成边界；创建后补充 task 引用>

## Recovery Handoffs

- <跨上下文恢复快照在 Memory 侧，经 memory offer-handoff/accept-handoff 认领>
