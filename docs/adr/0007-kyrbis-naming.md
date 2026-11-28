---
title: ADR-0007：Kyrbis 与 KRX 命名
description: 项目品牌、外层管理器与 Runtime 的名称含义、读音和目标命令边界
owner: maintainers
updated: 2026-11-29
---

# ADR-0007：Kyrbis 与 KRX 命名

> 状态：已接受，已实施。当前代码、npm manifest、文档、默认用户路径、安装记录与协议标识已经切换；npm 发布、GitHub 仓库改名和其他外部写入不在本次实施范围内。

## 1. 背景

`Harnessmith` 可以拆成 **Harness + Smith**，即“打造 Harness 的人”。这个组合与项目定位是吻合的，但在实际传播和使用中存在三个问题：

1. **同类项目撞名。** 已有其他项目使用 HarnessSmith，并且同样面向 Agent Harness。相同名称不利于搜索结果、口口相传和跨生态分发。
2. **名字偏长。** `harnessmith` 有 11 个字母，完整包含含义需要额外解释，在 CLI 高频输入和口播时不够轻便。
3. **拼写辨识度不高。** `ssmith` 的连续拼写不常见，用户和模型都可能多写、少写或拆错字母。

此前的候选还考虑过 `Hades`，因为它简短、鲜明且具有神话气质。但 Hades 已有面向 AI Coding 的 CLI、Agent 和会话管理产品使用，不能解决最需要消除的同类歧义。

同时，ADR-0006 已将原 `harnessmith` 外层管理器与 `harness` Runtime 拆为同一 npm 包中的两个独立命令。新的名称因此需要同时回答两个问题：项目叫什么，以及用户日常直接运行的 Runtime 命令叫什么。

## 2. 命名决策

新品牌使用 **Kyrbis**：项目名、外层管理器和目标 npm 名称统一为 `kyrbis`；Runtime 的短命令使用 **`krx`**。

| 对象 | 当前名称 | 目标名称 | 职责是否改变 |
| --- | --- | --- | --- |
| 项目与品牌 | Harnessmith | **Kyrbis** | 否 |
| 外层安装与生命周期管理 | `harnessmith` | **`kyrbis`** | 否 |
| 宿主中立 Runtime | `harness` | **`krx`** | 否 |
| Runtime harnessVersion | `harnessVersion` | 保持原字段语义 | 否 |

目标命令关系沿用 ADR-0006，不合并为一个命令：

```json
{
  "bin": {
    "kyrbis": "bin/kyrbis.mjs",
    "krx": "bin/krx.mjs"
  }
}
```

当前 `package.json` 已采用上述映射，launcher 与 Runtime bundle 文件名同步为公开命令。使用方式为：

```bash
kyrbis setup --agent codex --dry-run
kyrbis setup --agent codex

krx health --json
krx task checkpoint
krx memory search
```

一次性执行时，仍通过显式包名选择 Runtime 来源：

```bash
npx --yes --package kyrbis krx health --json
```

两个命令仍来自同一个包，不引入独立的 Runtime 发布包。

## 3. Kyrbis 的含义

`Kyrbis` 源自古希腊语 **κύρβις**，指承载法律或其他权威铭文的板、柱或铭文载体。其复数 `kyrbeis` 在古典文献中更常见。承载的内容不限于法律，还包括消息、神谕、地图等公开记录。

它最核心的意象不是“法律本身”，而是：

> **让一份权威记录被铭刻、公开、保存，并在需要时被重新找到。**

这与项目的职责有自然对应：

| Kyrbis 的意象 | 项目的对应行为 |
| --- | --- |
| 铭刻并公开权威文本 | 由用户维护一套个人规则与工作方式 |
| 将同一文本公开给不同读者 | 通过 Adapter 分发到不同 Coding Agent 宿主 |
| 记录不会只存在于一次阅读中 | 通过 Memory、Task 和备份保存跨会话工作状态 |
| 需要时重新发现正文 | 通过 route、search 和文档路由按需披露信息 |

因此，Kyrbis 表达的不是 Policy Engine 或对 Agent 的法律强制，而是**单一来源、公开记录、一致分发和持久可发现**。Guidance 与 Enforcement 的既有边界不因新名字改变。

可以用一句话解释这个名称：

> **Kyrbis — One source. Every host.**
>
> 一套个人工作方式，贯通每个 Coding Agent。

历史细节只作为品牌意象，不作过度断言：完整实物没有留存，其具体形状以及它与 `axones` 的关系仍有学术讨论。品牌说明以“权威铭文的载体”为准，不依赖某一种形状复原。

## 4. KRX 的含义

`krx` 保留 `kyrbis` 中的 **KR**，作为同一品牌下 Runtime 的简短可执行名称。X 是命令识别符号，不需要把它强行扩展成第三个古典词或独立产品品牌。

这一名称遵循两个职责差异：

- `kyrbis` 用于项目介绍、安装和生命周期管理，保留完整品牌，便于阅读和识别；
- `krx` 用于高频 Runtime 操作，缩短输入路径，使命令更直接。

例如：

```text
Kyrbis — 外层管理品牌
  └─ krx — Runtime 短入口
```

KRX 不改变 Runtime 的职责：它运行宿主中立的 bootstrap、Memory、Task、route、search、health、backup 等命令，**不替代 Coding Agent，也不启动通用 Agent Runtime**。

已发现 `krx-cli` 也注册了 `krx` 可执行命令。结合双方功能差异、使用范围和低共装概率，本决策接受这项有限的环境冲突，而不是将其视为绝对否决条件。安装和文档仍应提示实际命令解析来源；包内继续通过绝对路径调用 Runtime，避免内部行为依赖全局 PATH。

## 5. 名称与读音

品牌书写采用首字母大写的 **Kyrbis**，包名和命令使用小写的 `kyrbis`、`krx`。

- **Kyrbis**：英文品牌读音约定为 **KER-bis**，近似 `/ˈkɜːr.bɪs/`；中文读作 **克尔比斯**，重音在“尔”。
- **krx**：建议直接逐字母读 **K-R-X**，中文同样按字母读，不需要强行拼成单词。

KER-bis 是便于品牌传播的读法，不声称它是唯一的古希腊语重建读法。按古希腊语重建，`κύρβις` 大致为 `/ˈkyr.bis/`，其中 `y` 接近法语 `u` 或德语 `ü` 的音值。

## 6. 不变的边界

本次改名只改变品牌、公开命令标识及其文件路径，不改变既有技术模型：

- 外层与 Runtime 的职责划分、版本语义和错误边界保持不变；
- 项目仍是跨 Host 的 Personal Harness 分发与工作状态控制层，不更名为 Agent Runtime、模型网关或多 Agent 调度器；
- `harness` 作为通用技术术语可以继续使用；Runtime workspace 使用 `packages/krx`，skill 目录与名称使用 `krx-harness`；Runtime 文件使用 `bin/krx.mjs` 与 `dist/krx.mjs`，外层 launcher 使用 `bin/kyrbis.mjs`；
- 包内仍使用绝对路径执行 Runtime，健康检查不依赖全局 Runtime 命令名；
- 本 ADR 本身不授权 npm 发布、旧包弃用、Git 提交、推送或其他外部写入。

## 7. 实施与验收边界

后续迁移应分别核验品牌变更和命令契约，不能仅凭全局字符串替换判断完成：

1. 目标 npm 包同时提供 `kyrbis` 与 `krx`，两者的帮助、版本和错误保持各自 owner；
2. 外层拒绝 Runtime 命令的行为不变，包内 Runtime 不通过 PATH 转发；
3. 离线与显式在线 global 安装后，两个 PATH shim 的行为均经过验证；
4. `--package kyrbis krx ...` 能选择预期 Runtime，且已知其他 `krx` 命令有明确的环境诊断说明；
5. 本次实施已明确采用直接改名：用户目录、文档链接、导出数据、安装记录、备份与协议标识均使用新名称，不提供旧格式读取、自动迁移或兼容回退；旧用户数据保持原处，不删除；旧发布证据不手工改写，新发布时重新生成；
6. 实施完成后运行 `pnpm run preflight`，发布清单另行执行 `npm pack --dry-run`。
