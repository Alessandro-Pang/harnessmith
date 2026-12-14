---
title: 安装器 CLI
description: Kyrbis 外层 CLI 的命令、选项与示例
owner: maintainers
audience: users-and-maintainers
status: active
updated: 2026-11-29
---

# 安装器 CLI

Kyrbis 有两条 CLI，分工不同：外层 `kyrbis` 负责「装进去、装得安全」——宿主 Adapter、安装事务、备份与恢复；安装后日常使用的路由、检索、Memory、Task 命令属于内嵌 Runtime，由独立的 `krx` 命令承载，见[运行时 CLI](/reference/runtime-cli)。这一页只讲外层 `kyrbis`。

所有命令都用 `npx kyrbis <command>` 运行。`kyrbis --version` 输出 npm 包版本；Runtime 的 harnessVersion 用 `krx --version` 查看。先看全量命令表，再按场景展开。

## 命令总览

| 命令 | 作用 | 是否写入 |
| --- | --- | --- |
| `setup` | 预览、确认、安装并验证首个 Harness | dry-run 否；确认后是 |
| `adopt` | 盘点并安全导入已有 Host 规则 | 默认否；确认精确提案后是 |
| `kyrbis` / `install` | 安装或升级 Harness | 是 |
| `status` | 检查安装所有权与完整性 | 否 |
| `restore` | 恢复当前记录指向的文件备份 | 是 |
| `uninstall` | 恢复当前记录的备份并移除当前指令和记录 | 是 |
| `capabilities` | 输出 Adapter 范围、激活和权限边界 | 否 |
| `diagnostics` | 预览本地脱敏诊断报告 | 否 |
| `export` | 预览或写入版本化 personal overlay bundle | 仅提供 `--output` 时是 |
| `import` | 校验并规划或导入 personal overlay bundle | 默认否；确认精确提案后是 |
| `codex-hook` | 管理受管 Codex PreCompact/SessionEnd receipt hook（install/restore/uninstall） | install/restore/uninstall 是；审查仍走官方流程 |

## 通用选项

| 选项 | 说明 |
| --- | --- |
| `-a, --agent <name>` | 目标宿主；可重复或使用逗号分隔 |
| `--project <path>` | Cursor 项目根，默认当前目录 |
| `--force` | 备份并替换 unmanaged 或已修改文件 |
| `--json` | 输出机器可读 JSON |
| `-y, --yes` | 禁用提示；未指定宿主时默认 Codex |
| `--dry-run` | 只预览目标，不执行写入 |
| `--no-init-global` | 跳过共享全局 Memory 初始化 |
| `--explain` | 仅用于 `status`；解释状态、证据、风险和安全下一步 |
| `--proposal <id>` | 用于 `adopt` 与 `import`；绑定先前只读扫描返回的精确提案 |
| `--output <file>` | 仅用于 `export`；写入一个不存在的新 bundle 文件 |
| `--input <file>` | 仅用于 `import`；读取待校验的本地 bundle |
| `-v, --version` | 输出版本 |
| `-h, --help` | 输出帮助 |

两个容易误用的选项值得单独说明。`--yes` 只关闭交互、并在未指定宿主时选择 Codex；它不会自动接受文件冲突。`--force` 会接管 unmanaged 或已修改文件，使用前必须先审阅 dry-run/status 和备份目标，确认自己知道会覆盖什么。

`--agent` 的取值是 48 个默认 Host ID（公开名与固定版本 `skills` 注册表 ID 一致，无别名）加显式 special 项 `claude-code`、`cursor`；`all` 只展开 48 个默认项，不包含 special。`capabilities --json` 只列出 48 个默认项及其能力（special 需显式 `--agent claude-code,cursor`），**不含路径**；解析后的实际路径以 `setup --dry-run --json` 为准。完整名单见[宿主支持](/guide/hosts)。

## 首次配置 `setup`

`setup` 把 Host 选择、目标根、Adapter 能力边界、文件状态、预期变更、不变项和恢复命令组织成一份共享计划。`--dry-run`、交互确认和 `--json` 使用完全相同的计划结构。预览看到什么，写入就发生什么；非交互实际写入必须显式提供 `--yes`。

```bash
npx kyrbis setup --agent codex --dry-run --json
npx kyrbis setup --agent codex
npx kyrbis setup --agent cursor --project /path/to/project --yes --json
```

计划把目标区分为 `missing`、`managed`、`unmanaged` 和 `modified`，并明确 `unsupported` 与 `host-dependent` 边界。确认步骤不会绕过安全策略：`unmanaged` / `modified` 默认拒绝，只有审阅所有权和备份行为后才能显式使用 `--force`。Host 文件事务失败会尝试回滚；skill 在 Host 提交后失败则明确报告部分完成，并保留已提交的 Host 文件。

成功报告里的 `installed-and-healthy` 只表示安装所有权与内嵌 Runtime 的确定性检查通过；真实 Host 中的模型行为、工具权限、认证或运行时事件不在其中。报告内的 First Value 状态使用统一的 `installed`、`healthy`、`host-configured`、`host-verified`：setup 可本地证明前两项，后两项在没有真实 Host 证据时保持 `inconclusive`。下一步先运行 `diagnostics --agent <agent> --json`，再执行文档中的首次只读受控任务；完整 journey 见 [首次价值循环](/guide/first-value-loop)。

## 安全接管 `adopt`

`adopt` 解决一个常见处境：你已经在宿主里维护了一份自己的 AGENTS.md，不想被覆盖，也不想手工搬。它默认只读扫描已有 Host 规则，将内容逐项分类为 managed-compatible、user-owned overlay、冲突规则、Host-specific 配置或不可导入内容，并返回导入 diff、备份目标、owner、回滚路径与内容绑定的 `proposalId`。

```bash
# 第一步只读预览
npx kyrbis adopt --agent codex --json
npx kyrbis adopt --agent cursor --project /path/to/project --json

# 审阅后，以原样 proposalId 明确确认
npx kyrbis adopt --agent codex --proposal <proposalId> --yes --json
```

非交互写入必须同时提供 `--yes` 和精确 `--proposal`。文件在预览后发生变化时，提案失效并停止；secret、symlink、未知格式、越界路径与已修改的受管文件一律 fail closed。确认后的接管复用安装事务的完整预检、operation lock、精确备份与回滚，并只把可移植规则追加到用户所有的 personal overlay；Host frontmatter、受管理分发、可变 state 与项目 `.agent-docs` 不会混入 overlay。成功后再次运行只返回幂等的 `already-adopted`。

## 可解释状态 `status --explain`

```bash
npx kyrbis status --agent codex --explain
npx kyrbis status --agent codex --explain --json
```

解释输出包含 `observedState`、`reasonCode` 和 action `code`，逐项列出安装记录、受管理输出与备份证据。破坏性版本可能调整 JSON 契约，消费者应以发布的 schema 4 输出为准。

本地状态可判定为 `managed`、`modified`、`unmanaged`、`partial` 或 `missing`；`unsupported` 表示没有 Adapter 契约并在路径解析前停止。每个文件单独报告 checksum 是否符合当前记录，不再额外计算全局 content fingerprint。本地 checksum 不证明 Host 已加载文件、模型行为、权限或认证状态；这些结论固定为 `inconclusive` / `host-dependent`。

`status` 的 First Value 投影只把 `managed` 映射为 `installed: passed`；因为该命令不运行 Runtime health，`healthy` 仍为 `not-checked`。managed 状态的统一下一步是 `diagnostics --agent <agent> --json`。建议动作只作为下一步展示，带有 `automatic: false`、`destructive: false` 和授权要求，不会由 `status` 自动执行。

## 脱敏诊断 `diagnostics`

```bash
npx kyrbis diagnostics --agent codex --json
```

报告只包含 allowlist 中的版本、Adapter capability、状态码、计数、SHA-256 摘要、采集预算、失败分类和复核命令。原始 prompt、模型输出、tool arguments、文件正文、环境变量、secret、用户标识符和本地路径不能进入报告；未知字段由 schema 拒绝。命令只把报告预览到 stdout，不写文件也不上传，分享前由你审阅。默认把「能不能给别人看」的决定留在你手里。

每个子命令最多读取 256 KiB，最长运行 10 秒。超限、超时、无输出和无效 JSON 都保留为稳定失败分类；一个采集步骤成功不会覆盖此前失败。未初始化的项目 Memory 和未执行的真实 Host 行为明确标为 `inconclusive`。

## 受管 Codex hook `codex-hook`

```bash
npx kyrbis codex-hook install --dry-run --json
npx kyrbis codex-hook install --json
npx kyrbis codex-hook restore --json
npx kyrbis codex-hook uninstall --json
```

只安装受管 PreCompact/SessionEnd receipt hook：hook 把精确 JSON 交给 `krx host signal` 做确定性接收，不做模型调用，超时遵守官方限制。hook 审查仍走 Codex 官方流程，Kyrbis 不自动信任。真实 Codex 投递尚未运行验证，公开状态保持 guided/not-measured，不得写成 host-verified。

## 版本化导出与导入

```bash
# 预览并可选写入一个新文件；不会覆盖已有输出
npx kyrbis export --json
npx kyrbis export --output ./harness-config.json --json

# 第一步只校验 bundle、digest、目标状态并返回 proposalId
npx kyrbis import --input ./harness-config.json --json

# 审阅后确认完全相同的 bundle 与目标状态
npx kyrbis import --input ./harness-config.json --proposal <proposalId> --yes --json
```

v1 bundle 只允许 personal overlay 的 `AGENTS.md` 和 Repository Map 两种表示；managed distribution、可变 state、全局/项目 Memory、Host credential、cache、临时文件和任意 workspace 内容始终排除。allowlist 文件含高置信 secret 或超过 256 KiB 时不会进入 bundle，并将导出标记为 `partial`。宁缺毋滥。

import 对未知 schema、未知字段、digest 不一致、路径越界、symlink 和无效 UTF-8 fail closed。目标缺失时可创建，内容相同则幂等跳过；任何不同内容均视为 conflict，不能用 import 或 adopt 覆盖、合并 bundle；先自行备份或移走冲突目标，也可编辑 bundle 后重新生成提案。实际写入持有 personal root coordination lock，并在失败时按快照回滚；提案后的 bundle 或目标变化会使 `proposalId` 失效。

## 示例

```bash
# 交互式安装
npx kyrbis

# 首次配置引导
npx kyrbis setup --agent codex --dry-run
npx kyrbis setup --agent codex

# 多宿主安装前预览
npx kyrbis --dry-run --agent codex,opencode,kimi-code-cli

# Cursor 项目安装
npx kyrbis install --agent cursor --project /path/to/project

# 自动化检查
npx kyrbis status --agent codex --json
npx kyrbis status --agent codex --explain --json
npx kyrbis adopt --agent codex --json
npx kyrbis capabilities --json
npx kyrbis diagnostics --agent codex --json
npx kyrbis export --output ./harness-config.json --json
npx kyrbis import --input ./harness-config.json --json

# 回退生命周期
npx kyrbis restore --agent codex
npx kyrbis uninstall --agent codex
```

## 自动化输出与退出码

非交互调用应显式指定 `--agent`，需要稳定协议时使用 `--json`。JSON 失败输出为单条 stderr 对象，形状为 `{version:1, ok:false, error:{code,message,exitCode}, unsupportedSchema?}`；`message` 与 `exitCode` 位于 `error` 之下。脚本可以稳定解析，不需要解析人类可读文本。注意 `status --json` 可能以非零退出并把状态文档写到 stdout，而**没有** stderr 错误对象。

| Exit code | 含义 |
| ---: | --- |
| 1 | 未分类内部错误；也包括 `status` 发现非 managed 状态、`setup` 验证失败、Host 提交后 skill 事务失败（部分完成） |
| 2 | CLI 用法错误 |
| 3 | 安全或完整性拒绝（含 adopt/import 阶段的冲突） |
| 4 | operation lock 冲突 |
| 5 | 没有可操作的安装状态（如 restore 找不到安装记录） |

命令行参数是外层分发器契约。内嵌 Harness CLI 由独立的 `krx` 命令承载，负责文档路由、Memory、Task、仓库关系与审计；完整用户命令见[运行时 CLI](/reference/runtime-cli)，设计边界见[记忆与任务](/concepts/memory-and-tasks)。
