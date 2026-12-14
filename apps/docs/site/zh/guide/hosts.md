---
title: 宿主支持
description: 48 个默认 Host 与显式 special 项的安装范围、路径规则与「支持」的准确含义
owner: maintainers
audience: users
status: active
updated: 2026-11-29
---

# 宿主支持

本文回答三个实际问题：Kyrbis 能装进哪些 Coding Agent、文件会写到哪里、所谓“支持”到底承诺了什么。先看表格选择宿主，再用 `setup --dry-run --json` 查看你这台机器的最终路径；不要根据默认路径猜测写入位置。

Kyrbis 当前登记 50 个 Adapter：48 个默认 Host 加 2 个显式 special 项（Claude Code、Cursor）。可以把 Adapter 理解成「翻译层」：它负责路径解析和文件格式适配，让同一套个人规则落进不同宿主约定的位置。它不替代宿主自身的模型循环、工具调度、sandbox 或权限批准——那些仍然是宿主的地盘。

为什么要用 Adapter 而不是直接写文件？因为每个宿主对「规则入口」的约定不一样：有的读用户主目录下的固定文件，有的读项目目录，有的要求特定 frontmatter 格式。如果把这些差异硬编码进分发模板，模板就会和宿主耦合，换个宿主就得改模板。Adapter 模式把「写什么」（宿主中立的 Harness）和「写到哪里、用什么格式」（宿主相关）分开，新增宿主只需要新增一个 Adapter，不动模板。

## 默认集合与 special 项

默认集合是 48 个 Host：47 个公开名与固定版本 `skills` 注册表 ID 同名，另加 `deepseek`（skill 显式按 `pi` 安装到共享根）。`--agent all` 只展开这 48 个默认项；`claude-code` 与 `cursor` 是显式 special 项，必须单独指名，不会被 `all` 选中。公开名没有别名；79 个候选的完整分类冻结在 `packages/evaluation/catalog/hosts/host-registry-classification.v1.json`。

| 宿主 | `--agent` | 默认规则入口 | 范围与激活 |
| --- | --- | --- | --- |
| Codex | `codex` | `${CODEX_HOME:-~/.codex}/AGENTS.md` | 全局；宿主默认 |
| OpenCode | `opencode` | `~/.config/opencode/AGENTS.md`（固定路径） | 全局；宿主默认 |
| Kimi Code CLI | `kimi-code-cli` | `${KIMI_CODE_HOME:-~/.kimi-code}/AGENTS.md` | 全局；宿主默认 |
| Zed Agent | `zed` | `~/.config/zed/AGENTS.md`（Windows：`%APPDATA%\Zed\AGENTS.md`） | 全局；宿主默认 |
| DeepSeek Harness | `deepseek` | `${DSH_HOME:-~/.dsh}/AGENTS.md` | 全局；宿主默认 |
| Pi Agent | `pi` | `${PI_CODING_AGENT_DIR:-~/.pi/agent}/AGENTS.md` | 全局；宿主默认 |
| Claude Code | `claude-code`（special） | `${CLAUDE_CONFIG_DIR:-~/.claude}/AGENTS.md` 与 `CLAUDE.md` | 全局；宿主默认 |
| Cursor | `cursor`（special） | `<project>/.cursor/AGENTS.md` 与 `rules/krx-harness.mdc` | 项目；MDC always |

其余 42 个默认 Host（如 `qwen-code`、`grok`、`goose`、`crush`、`cline`、`warp`、`devin`、`windsurf`、`antigravity` 等）使用同样的全局模式；`capabilities --json` 只给出默认项与能力（不含路径、不含 special），各自实际路径以 `setup --dry-run --json` 为准。想查看当前版本登记的宿主和能力范围，可以使用：

```bash
npx kyrbis capabilities --json
```

这个命令适合写脚本或确认“这个 Adapter 是否存在”。它输出的是 Adapter 的能力声明，不会替你解析当前项目根、环境变量和文件冲突，也不会写入文件。要得到本机本次安装的真实目标，请运行：

```bash
npx kyrbis setup --agent codex --dry-run --json
```

dry-run 输出包含解析后的目标、每个文件的状态、冲突、备份和恢复提示；它才是安装前判断“最终会改哪里”的依据。

## 全局宿主与项目宿主

默认 Host 都是全局安装：Adapter 把个人规则入口渲染进宿主约定的用户目录，并通过 `skills` 把 skill 装进宿主的 skill 目录，装一次对所有项目生效；Cursor 是唯一的例外——它写入你明确授权的项目根，省略 `--project` 时使用当前工作目录，换一个项目就要再装一次。

为什么 Cursor 要特殊处理？因为它的规则加载机制是项目级的：`.cursor/rules/` 目录下的 MDC 文件随项目走，而不是随用户走。这意味着如果你想在多个项目里用同一套 Harness，需要在每个项目里各装一次。好消息是安装是可重复的，且每次都会做冲突检查，不会因为你忘了装过就重复写入。

无论哪种范围，所有路径在写入前都会先做 containment 与 symlink 检查，防止目标被符号链接引到预期之外的位置。这个检查的实际意义是：如果你或某个工具曾经把 `~/.codex` 链接到了别的地方（比如一个同步盘），安装器会发现并停下来，而不是把文件写进你意想不到的位置。

上表里的入口都是 Kyrbis 渲染出的普通副本，不是符号链接。skill 按 [Agent Skills](https://agentskills.io/specification) 约定组织——`SKILL.md` 是发现入口，`docs/` 是按任务路由的规则文档，`assets/` 放模板和 schema；skill 内没有脚本或 Runtime 副本，全局 `krx` 是唯一公开 Runtime 入口，直接执行 npm 包根目录中同版本的 `dist/krx.mjs`。skill 的安装与卸载完全交给固定版本的生产依赖 `skills@1.7.6`：安装器渲染包内模板后调用 `skills add`，卸载时调用 `skills remove`，规范副本与宿主链接由 `skills` 拥有。`skills` 把规范副本写到 `~/.agents/skills/krx-harness`，再链接进每个宿主自己的全局 skills 目录；共享根只属于 cline、codex、fx、kimi-code-cli、pi、warp、zed（DeepSeek 经 `pi` 共用该根）。OpenCode 的 skill 位于 `~/.config/opencode/skills/krx-harness`；Claude Code 的 skill 位于 `~/.claude/skills/krx-harness`，由 `skills` 管理；Cursor 是项目范围，skill 位于 `<project>/.agents/skills/krx-harness`。Cursor 的 `.cursor/rules/krx-harness.mdc` 仍由 Kyrbis 渲染，因为 MDC frontmatter 需要按宿主生成。实际效果是：所有宿主共用同一个 npm 包版本，升级一次即更新所有已安装宿主，不可能出现两个宿主停在不同 Harness 版本的情况。Kyrbis 不创建也不依赖 `~/.agents/kyrbis` 共享目录。

你的数据保存在用户数据目录，默认 `~/.kyrbis`（可用 `HARNESS_HOME` 覆盖），与分发内容分离：`state/`（Task ledger、索引等可变运行状态）、`rules/`（个人 overlay，可用 `HARNESS_PERSONAL_HOME` 覆盖）和 `memory/`（跨项目 Memory，可用 `HARNESS_MEMORY_HOME` 覆盖）。这些目录由全局 CLI 在首次安装时初始化一次，升级从不改写它们，`uninstall` 也从不删除它们。

每个宿主在入口旁保留一份小的 `schemaVersion: 4` 安装记录 `.kyrbis/install.json`（Cursor 的记录在 `.cursor/.kyrbis/`）。记录只存当前版本、时间戳、普通文件清单、checksum 和当前备份；`restore` 与 `uninstall` 只处理这一层，不遍历旧安装链。每个宿主独立恢复，用户数据始终保留。skill 的移除同样交给 `skills`，Kyrbis 不直接删除 skill 目录。

旧版本的安装记录、Hub 链接和宿主内 Runtime 副本不再自动升级或管理；当前安装器也不会删除旧目录。已有用户的迁移步骤和破坏性影响见[迁移指南](/reference/migrations)。

环境变量解析和目标文件名属于外层 Adapter，分发模板保持宿主中立。要判断你本机的实际目标路径，优先跑一次 `--dry-run --json`，不要凭文档猜。环境变量和平台差异都可能让真实路径和默认值不同。一个常见例子：如果你设置了 `CODEX_HOME`，Codex 的规则入口就在你指定的位置而不是 `~/.codex`。注意 OpenCode 是固定路径 `~/.config/opencode/AGENTS.md`：`OPENCODE_CONFIG_DIR` 和 `XDG_CONFIG_HOME` 都不会迁移它，XDG 支持必须先有冻结的官方源码证据。dry-run 会把解析后的真实路径列出来，装之前看一眼，可以避免「装完了找不到文件」的困惑。

## 各宿主的差异与注意事项

- **Codex**：除规则入口外，还提供受管 PreCompact/SessionEnd receipt hook 生命周期（`kyrbis codex-hook install|restore|uninstall`），hook 只把确定性信号交给 `krx host signal`，不做模型调用。hook 审查仍走官方流程，Kyrbis 不自动信任；真实 Codex 投递尚未运行验证，公开状态保持 guided/not-measured。
- **Cursor**：Kyrbis 只把自己管理的文件写进 repository-local Git exclude 与 `.cursor/.ignore`，不会隐藏或覆盖团队已有的整个 `.cursor/` 目录。和团队共享仓库时，不会干扰他人的配置。这个设计的出发点是：`.cursor/` 目录通常已经存在，里面可能有团队共享的规则或设置，Kyrbis 只往里加自己管理的文件，并在 Git exclude 里登记，让 `git status` 不会被这些本地文件刷屏。
- **Kimi Code CLI**：Adapter 面向当前 TypeScript/Node.js 实现的 Kimi Code CLI，使用 `KIMI_CODE_HOME`；它不接管旧 Python `kimi-cli` 用的 `~/.kimi/` 目录。如果你的目录是旧的，先确认自己跑的是哪个版本。这个区分容易踩坑：两个版本的 CLI 可以共存，规则入口完全不同，装错了版本会看到「装了但 Agent 没反应」的现象。
- **DeepSeek Harness**：Adapter 面向官方 `dsh` / `@deepseek-ai/dsh`，只托管用户全局 `$DSH_HOME/AGENTS.md`；项目根/嵌套候选、权限与 sandbox 仍由宿主负责。兼容性仅针对 `@deepseek-ai/dsh@0.1.1-rc.2`、`@deepseek-ai/dsh-agent-instructions@0.1.1-rc.2`、上游 tag `dsh-v0.1.1-rc.2`（commit `b150a551b8d465e31e418e1b2eaf5e79bbb7d28e`）的验证结果声明，其他 revision 需重新验证。完整边界见[架构设计](/concepts/architecture#deepseek-harness-契约来源与验证边界)。
- **Pi Agent**：Adapter 面向官方 `@earendil-works/pi-coding-agent`，只托管用户全局 `$PI_CODING_AGENT_DIR/AGENTS.md`（默认 `~/.pi/agent/AGENTS.md`）。该目录同时保存 Pi 的 sessions/settings/auth；Host 文件事务只写指令与 `.kyrbis/install.json`，不接管这些状态，skill 由 `skills` 独立管理。Pi 没有内建权限系统，以用户进程权限运行；`AGENTS.override.md` 会替代同目录的 `AGENTS.md`。当前未锁定特定 Pi 版本，完整边界见[架构设计](/concepts/architecture#pi-agent-契约来源与验证边界)。

精确兼容要求以对应 npm 发布包中的 `llms.txt` 为准，那是每次发布时最新的契约。如果你在读这份文档的离线副本，或者距离发布有一段时间了，`llms.txt` 里可能有更新的说明。

## 「支持」如何解释

「支持」表示该 Adapter 已实现安装生命周期、能力描述和自动化回归；不表示每个宿主版本都完成了真实运行评测。这是两层不同的承诺，别混用。默认 Host 的分布能力是 implemented；没有真实运行记录的宿主一律保持 not-measured（矩阵中为 `inconclusive`），不得写成 host-verified。Codex 另有已实现的受管 hook 与真实 Host transport（矩阵中为 `executable`），但在产生绑定候选包的真实 run 证据之前，同样不是 host-verified。

为什么要把这两层分开？因为「安装器能写进去」和「宿主真的按预期工作」是两回事。前者 Kyrbis 可以完全控制并测试：路径对不对、格式对不对、冲突检查是否生效。后者取决于宿主自身的行为：它是否按约定读取规则、是否在正确时机加载、权限系统是否按预期工作。Kyrbis 可以声明「我按宿主的公开契约写入了」，但不能替宿主承诺「宿主一定会这么做」。

逐项声明与证据路径，以仓库中的
[capability-evidence.yaml](https://github.com/Alessandro-Pang/kyrbis/blob/main/apps/docs/site/capability-evidence.yaml)
为准。真实宿主评测与发布门禁的限制，见[证据与评测](/concepts/evidence-and-evaluation)。
