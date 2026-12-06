# Kyrbis Contributor Guide

Kyrbis 是向 48 个默认 Host（公开名与固定版本 skills 注册表 ID 一致，含 Codex、OpenCode、Kimi Code CLI、Zed Agent、DeepSeek Harness、Pi Agent 等）及显式 special 项 Claude Code、Cursor 分发个人 Agent Harness 的 npm initializer。详细贡献规范见 `CONTRIBUTING.md`；内置 Harness 架构见
`template/skills/krx-harness/docs/core/harness-cli-architecture.md`。

## 不可破坏的边界

- `packages/cli/src/` 只负责宿主 Adapter、安装事务、备份、恢复与发布边界；通用 Harness 能力放在
  `packages/krx/src/`。
- `packages/evaluation/` 是私有、Dev-only 的评测包，统一承载 Catalog、HostAdapter、Runner、Scorer、Evidence 与 Eval Gate；它可消费
  CLI/KRX 的显式 internal entrypoints，CLI、KRX、Shared 不得反向依赖它，评测源码、测试、catalog 与 schema 不得进入生产 Runtime 或 npm 包。
- `packages/shared/src/` 只放 CLI 与 Harness 共用的宿主中立叶级原语，不得反向依赖任一调用包；它保持私有，
  构建时必须内联进根 `dist/`，不能成为发布包的运行时 workspace 依赖。按职责分目录，调用方直接引用具体
  子路径，不在 CLI/Harness 保留 re-export 或共享实现的单测。
- 根 `dist/`（含内嵌 Runtime bundle `dist/krx.mjs`）是构建产物，只修改 TypeScript 源码。
- 测试跟随所属代码放入被测模块就近的 `__tests__/`；只有跨域契约测试与共享 fixture 可留在包级 `__tests__/` 的分类子目录。不要在仓库根目录新建 `test/` 或 `tests/`。
- 受管理分发、可变 `state/`、共享个人规则 `~/.kyrbis/rules/` 和非权威记忆
  `.agent-docs/` 必须保持分离。项目 Memory 只使用 ADR-0005 的中央 store；旧 checkout Memory、binding 和 journal 直接拒绝，不读取、不迁移、不删除。
- 新增宿主身份、路径或环境变量只能进入外层 Adapter；分发模板保持宿主中立。
- skill 的安装与卸载交给固定版本 `skills`；Adapter 只渲染宿主 instruction file，Runtime 只从根 `dist/krx.mjs` 执行。
- 文件接管默认拒绝 unmanaged/modified 目标；跨 Adapter 操作必须先完整预检并支持回滚。
- Memory 使用 schema 2 的 SQLite 元数据 + Markdown 正文；Task 使用中央 project store 内的独立 `tasks/` 根，不写入 Memory DB。
- Task 只接受 schemaVersion 4 的结构化记录与证据，`complete` 只能通过 acceptance gate；旧 ledger 直接拒绝，并发写入必须持有任务锁。
- 安装器只管理 schema 4 的普通 instruction 文件和单份当前记录，不支持 pre-hub/Hub、符号链接布局、旧 record 或多层恢复；用户旧数据保持原处，不迁移、不删除。`init personal` 只创建缺失文件，不覆盖已有正文。
- Host 文件与 `skills` 是两个事务，必须明确报告部分失败，不能声称跨二者原子回滚。

## 验证

- 定向 Harness 测试：`pnpm run test:harness`
- 完整预检：`pnpm run preflight`
- 覆盖率门禁：`pnpm run test:coverage`
- 发布清单：`npm pack --dry-run`

未经明确授权，不执行 commit、push、tag、npm publish 或远端写入。
