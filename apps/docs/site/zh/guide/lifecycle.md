---
title: 安全生命周期
description: 安装、升级、迁移、恢复、卸载与故障处理的完整事务语义
owner: maintainers
audience: users
status: active
updated: 2026-11-28
---

# 安全生命周期

这一页说明 Kyrbis 如何处理会改动本地文件的操作，以及失败时哪些结果可以确认。每次写入都会先解析目标并完成预检，随后经过 staging、备份和提交；普通失败会尝试按本次记录的精确路径回滚。若回滚本身失败，系统会保留恢复所需的路径并把结果报告为失败，不能把这种情况当作「已经恢复」。

这些保护措施降低了误覆盖和半安装的风险，但不等于系统文件操作绝对不会失败。执行前仍应阅读 dry-run；遇到 rollback failure 时，应保留现场，按输出中的精确路径处理。

## 安装与升级

```bash
npx kyrbis install --agent codex
```

`install` 是安装或升级的直接命令，裸命令 `npx kyrbis` 默认执行的就是它。第一次接触某个宿主时更推荐用 `setup`：它按「预览 → 确认 → 安装 → 自动健康检查」的引导流程走，每一步都有人工确认的机会。两个命令的完整选项见 [安装器 CLI](/reference/cli)。

升级就是再跑一次 install。目标不存在，或仍与上一层安装记录一致时，可以安全接管；升级会保留可变 `state/`，不会把你的运行记录和受管理模板混在一起重置。skill 的安装与升级完全交给固定版本的生产依赖 `skills@1.7.6`（安装器渲染包内模板后调用 `skills add`）；Runtime 不复制到 skill 或用户数据目录，始终由全局 `krx` 命令执行 npm 包内同版本的 bundle。

### 遇到 unmanaged 或已修改的文件

目标已存在但不归 Kyrbis 管（`unmanaged`），或受管后被改过（`modified`）时，默认拒绝写入。`--force` 会先备份再替换，但应在理解差异后显式使用。

如果你的 AGENTS.md 里已经沉淀了自己的规则，不要直接覆盖。先运行 `adopt`，拿到只读 inventory 和内容绑定提案，审阅导入 diff、备份与回滚路径后，再确认同一个 `proposalId`：

```bash
npx kyrbis adopt --agent codex --json
npx kyrbis adopt --agent codex --proposal <proposalId> --yes --json
```

`adopt` 只导入可移植的规则正文；宿主专属配置留在原文件备份里，不会丢失。扫描或确认阶段发现 secret、symlink、未知格式、路径越界、受管文件被修改，或提案之后内容又变了，流程都会停下来等你处理。实际的写入与安装共享同一套预检、锁、备份和事务回滚。

## 配置迁移

换机器或换目录时，用 `export` / `import` 迁移个人配置。它们只迁移 user-owned personal overlay——也就是你自己维护的那一层；不复制受管 Runtime、`state/`、Memory、credential、cache 或 workspace 内容。受管部分本来就该由新机器上的安装重新生成，个人部分才需要搬家。

export 可以先在 stdout 预览要搬什么，确认后再用 `--output` 写入新文件；import 首次运行只返回冲突 plan 和内容绑定的 `proposalId`，审阅之后才以 `--proposal <id> --yes` 提交——和 adopt 一样，先看清单再动手。

一个硬边界：目标已有不同内容时，import 固定拒绝。它不能成为静默跨 root 合并或覆盖的入口。写入期间持有 personal root lock，失败按写前快照回滚；未知版本、篡改 digest、越界路径和 symlink bundle 都会在写入前被拦下。

## 只读预览与状态

```bash
npx kyrbis setup --agent codex --dry-run
npx kyrbis status --agent codex --json
```

`setup --dry-run` 展示目标但不写入；`status` 检查所有权与完整性。根命令执行的是 `install`，因此 `npx kyrbis --dry-run --agent codex` 等价于 `install --dry-run`（逐 adapter 的安装计划），**不等价于** `setup --dry-run`——后者才包含共享计划、`willChange`/`willNotChange`、恢复路径与最小只读示例。新文档统一使用显式的 `setup`。受限环境里的失败只能说明本次检查 `inconclusive`，不能自动推出「安装损坏」——区分这两者，可以省掉很多误判。

## 恢复与卸载

```bash
npx kyrbis restore --agent codex
npx kyrbis uninstall --agent codex
```

`restore` 恢复当前 `schemaVersion: 4` 记录指向的备份；`uninstall` 恢复当前记录中的备份并移除当前指令和记录，skill 的移除同样交给 `skills`（`skills remove`）。两者只处理一层普通文件，不再追溯历史 Hub、Runtime 副本或旧 record 链。它们先验证当前文件、备份关系和路径边界，不会删除共享或项目里的 `.agent-docs`、你维护的 personal overlay，以及 `~/.kyrbis` 用户数据。卸载或恢复一个宿主不影响其他宿主。

Host 文件与 skill 是独立事务。Host 已成功移除、skill 随后失败时，文件不会假装恢复；命令会明确提示 skill 可能仍在。旧版本记录必须由原版本卸载或在备份后手工处理，当前命令不会接管，详见[迁移指南](/reference/migrations)。

## 临时资源

staging、payload、release 和 eval 过程中会产生临时资源，应由创建者在成功与失败路径上各自清理。诊断有没有残留，可以跑：

```bash
pnpm run temp:scan
```

资源 owner、保留条件与安全删除边界见[临时资源生命周期](/reference/temporary-resources)。

## 常见故障

- **目标已存在且 unmanaged**：先看 dry-run / status 输出，确认来源后再决定是否走 `adopt` 或 `--force`。不要为了让命令通过而删除原文件。
- **检测到 symlink 或路径越界**：修正目标根或目录结构，不要绕过 fail-closed 检查。它们拦住的正是真正的风险。
- **Node 版本不满足**：升级到 Node.js 22.20.0 或更高版本，然后重新运行 dry-run。
- **多宿主操作中途失败**：Kyrbis 会按已提交的步骤回滚；再跑一次 `status --agent <agent> --explain`，逐个 Adapter 核对现场。
- **rollback failure**：保留输出中给出的 recovery path，不要重复执行覆盖性命令；先复制现场和备份，再按路径逐项恢复。
