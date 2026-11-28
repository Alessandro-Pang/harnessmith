---
title: ADR-0005：单一中央项目 Memory 与过渡协议退役
description: 破坏性收敛项目 Memory 布局、身份记录和初始化路径，删除旧布局回退及迁移协议
owner: maintainers
updated: 2026-11-27
---

# ADR-0005：单一中央项目 Memory 与过渡协议退役

> 状态：已接受。该决策是当前破坏性版本的产品契约；ADR-0002 中的分阶段迁移方案仅保留为历史决策记录。

## 1. 背景

分阶段实施同时保留了 checkout 内 `.agent-docs`、中央 projectMemoryStore、可选 projection，以及 layout binding、迁移、回滚和旧记录读取。多条读写路径使 Task、Memory、bootstrap、backup 和健康检查可能访问不同副本，也使锁域、事务恢复和目录所有权难以保持一致。

## 2. 决策

当前版本只支持一种项目 Memory 布局：

```text
<projectMemoryStore>/
├── .harnessmith-store.json
└── projects/
    └── <projectId>/
        ├── project.json
        └── agent-docs/
```

- checkout 可以选择通过受控 `.agent-docs` projection 查看中央 Memory；projection 不是第二份数据，也不是写入回退。
- `init project` 和需要项目 Memory 的显式写操作使用同一初始化链：项目身份、binding、store manifest、project record、Memory 脚手架和可选 projection。
- ProjectBinding 只使用 schemaVersion 2 的中央布局结构，不再包含 `memoryLayout`。
- `project migrate`、legacy move/migration rollback、`memory migrate`、`repository-map migrate` 及旧格式自动读取全部移除。
- 旧 checkout `.agent-docs` 实体目录、旧 binding 和旧 journal 一律 fail closed；Runtime 不读取、不复制、不迁移、不删除这些用户数据。
- `project move` 只重绑定中央项目的 checkout，并保留当前 Task rebase、锁、身份校验和崩溃恢复。
- 全局个人 Memory 仍位于独立的 `memoryHome`，不与项目 store 混用。

## 3. 模块边界

| 职责 | Owner |
| --- | --- |
| checkout、Git、包信息和 workspace digest | `packages/harness/src/lib/workspace/` |
| Memory 文档、中央 store、binding、projection | `packages/harness/src/lib/memory/` |
| 项目初始化、move、projection 用例编排 | `packages/harness/src/lib/project/` |
| Task ledger、验收和证据新鲜度 | `packages/harness/src/lib/task/` |
| bundle、Git backup、restore 和 durable sync | `packages/harness/src/lib/backup/` |

所有 binding 写入和删除必须经过 registry owner。项目写入必须持有与 store/move 一致的锁，并在锁内重新核验 context。任何 central manifest、project record、binding 或 projection 冲突都禁止写入。

## 4. 保留的安全机制

本决策删除的是旧格式和过渡协议，不删除当前事务能力：SafePath、有界读取、原子写、精确 pre-image、项目锁、Task acceptance gate、restore/sync journal、失败回滚和崩溃恢复继续保留。旧数据不被自动清理，避免破坏性版本把“停止支持”变成“删除用户内容”。

## 5. 后果

- 新项目只有中央一条读写路径，不再出现 legacy/central 双副本。
- 旧项目需要由用户显式决定是否人工处理旧目录；产品不提供自动迁移命令，也不静默接管。
- 初始化和恢复不得先随机生成与 bundle 冲突的项目身份；restore 使用来源 projectId 和 identity hint。
- 文档、CLI help、测试、架构门禁和发布指纹均以当前契约为准，不保留旧路径兼容桶或同名转发实现。
