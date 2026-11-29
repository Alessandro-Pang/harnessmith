---
title: 迁移指南
description: 升级 Kyrbis、Runtime 和 Memory 时的检查与恢复步骤
owner: maintainers
audience: users-and-maintainers
status: active
updated: 2026-11-29
---

# 迁移指南

当前公开 npm 版本会随发布变化，不在长期文档里复制当前版本号；升级前请以 `npx --yes kyrbis --version`（npm 包版本）和发布说明为准。

升级时要同时看三个版本：外层安装器（`kyrbis --version`）、安装后的 Runtime（`krx --version`），以及 Memory/Task 数据格式。它们可以独立变化；安装器升级成功，不代表旧 Memory 已迁移，也不代表真实 Host 已验证。

## 迁移前先留证

```bash
npx --yes kyrbis --version
npx --yes kyrbis status --agent codex --explain --json
npx --yes --package kyrbis krx version --json
npx --yes --package kyrbis krx memory check /path/to/project --indexed --json
```

保存上述 JSON 和当前 Git/工作区状态。先运行 `setup --dry-run --json`，确认目标文件是 `managed`、没有意外的 `modified` 或 `unmanaged`，再决定是否写入。

## 安装器迁移

推荐路径：

```bash
npx --yes kyrbis setup --agent codex --dry-run --json
npx --yes kyrbis setup --agent codex --yes --json
npx --yes kyrbis status --agent codex --explain --json
```

### 当前布局：`kyrbis` 与 `krx` 双命令，skill 交给 `skills`

当前布局（`kyrbis` 外层安装器与 `krx` Runtime 双命令、普通指令文件、`skills` 独立事务、npm 包内 Runtime）的完整操作协议以发布包内的 [llms.txt](https://github.com/Alessandro-Pang/kyrbis/blob/main/llms.txt) 为准；宿主路径见[宿主支持](/guide/hosts)，分层设计见[架构设计](/concepts/architecture)。

用户数据默认在 `~/.kyrbis`（`HARNESS_HOME` 可覆盖）。Kyrbis 不创建、读取或删除 `~/.agents/kyrbis` 与旧的宿主内 Harness 副本。如果你仍把个人规则留在旧位置，可自行搬移，或用 `HARNESS_PERSONAL_HOME` 指向原位置；personal overlay 初始化（`init personal`）只创建缺失文件，不覆盖已有用户正文。旧 Markdown Memory 布局（含 `profile.md`/`core.md` 或 inputs/sessions 目录树）会被 schema 2 存储直接拒绝，不能通过 `HARNESS_MEMORY_HOME` 继续当作当前存储使用；其中的线索需要经当前 typed 命令重新沉淀。

### 破坏性安装记录变更

当前安装只读取 `schemaVersion: 4` 的单层普通文件记录。旧版 `schemaVersion: 3` 及 schema 1/2、hub 链接、整棵 Runtime 副本与多层安装链均不再支持：不会自动升级，不能用当前 `status` / `restore` / `uninstall` 管理，也不会为了接管它们删除旧文件。

已有用户必须先备份自己的规则和配置。若需要干净移除旧版，使用原先安装的 Kyrbis 版本执行其卸载命令；或者在辨认哪些内容是旧版 managed 产物后手工移走旧产物与记录，再执行当前 `setup --dry-run` 和 `setup`。不要用 `--force` 绕过未知记录或覆盖尚未确认归属的文件。

新安装的 `restore` 只恢复本次 record 指向的普通文件备份；`uninstall` 只恢复当前记录的备份并移除当前指令和记录，不再逐层回收历史 Runtime 或 Hub。用户数据、`state/` 与 Memory 都不删除。

Host 指令文件与 `skills` 管理的 skill 是两个事务。Host 写入失败会尝试回滚 Host 文件；Host 已提交但 skill 失败时，命令会明确报告部分完成，不能把它当作完整回滚或完整安装。若旧 Hub 内脚本或每宿主 Runtime 路径仍被硬编码，请改为全局 `krx` 命令。

如果预览发现冲突，先停止并处理冲突；不要用 `--force` 掩盖未知内容。`restore` 只能处理当前记录，不能恢复未知记录或从未由 Kyrbis 接管的文件。

## Runtime 与 schema 迁移

Runtime 的 `version --json` 会报告 Harness、Task 和 Memory schema 版本。升级后先执行只读检查：

```bash
npx --yes --package kyrbis krx version --json
npx --yes --package kyrbis krx doctor
npx --yes --package kyrbis krx validate --project /absolute/project/path --json
npx --yes --package kyrbis krx memory check /absolute/project/path --indexed --json
```

未知 schema、缺少 owner 或引用断裂时，先保留原目录和输出，不要手工改 JSON。当前兼容值为 Task `schemaVersion: 4`、Memory `memorySchemaVersion: 2`（SQLite 元数据 + Markdown 正文）。旧 Markdown Memory root、Task v3 及更早记录、schema 1 backup/sync bundle 都只有拒绝路径：不提供旧 metadata 迁移命令，不通过推断修补旧格式，也不自动删除。升级后重新执行只读检查确认基线：

```bash
npx --yes --package kyrbis krx memory check /absolute/project/path --indexed --json
```

若检查报告未知 schema 或校验失败，结果应记录为 `inconclusive`，保留原数据并提交维护者处理。

## Memory 与 Task 数据迁移

Memory 是待核对线索，不是事实数据库。当前版本不自动迁移旧格式，不会把记忆自动提升为正式规则，也不会关闭 Task。

建议顺序：

1. 备份或复制旧 `.agent-docs/` 与共享 Memory（保留在原处，不搬进新 root）；
2. `memory check --indexed` 确认当前基线；
3. 对检查报告的旧格式文档，保留原文并记录影响路径与失败原因；
4. 不手工猜测改写 metadata，不把旧目录复制进 schema 2 root；需要保留的线索经当前 typed 命令重新沉淀，其余提交维护者决定处理方案；
5. 处理后再次执行 `memory check --indexed`、`task status` 和相关 verifier；
6. 失败时保留原文件，不重试不同目标。

`passed` 只能表示当前 verifier 通过；环境、宿主或外部 registry 无法确认时保持 `inconclusive`，不能为了完成迁移把它改成成功。

## 迁移后的验收

至少确认：

- `status --explain` 的当前记录、输出 checksum 与下一步建议符合预期；
- Runtime `doctor`、`health`、`validate` 和 Memory check 通过；
- Task acceptance 状态没有被迁移意外关闭；
- 需要真实 Host 的项目仍单独完成 Host Eval；
- 备份、proposal 和失败现场按生命周期规则保留或归档。

迁移成功只说明本地状态完成升级，不说明模型、工具权限、认证或宿主行为已经通过真实验证。
