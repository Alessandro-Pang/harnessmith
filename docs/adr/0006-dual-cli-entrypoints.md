---
title: ADR-0006：外层管理器与 Runtime 双命令入口
description: 在同一个 npm 包中拆分 harnessmith 与 harness，并直接退役外层 Runtime 转发
owner: maintainers
updated: 2026-11-30
---

# ADR-0006：外层管理器与 Runtime 双命令入口

> 状态：已接受，名称已被 ADR-0007 取代。双入口结构仍然有效；当前公开命令为 `kyrbis` 与 `krx`，本文的 `harnessmith`、`harness` bin 和示例均为历史名称，不保留旧命令兼容或过渡入口。

## 1. 背景

Runtime 原本通过 `harnessmith` 的首个位置参数识别并转发到同包 `dist/harness.mjs`。这会让外层安装器同时承担两套命令解析、帮助和错误边界，也使宿主规则无法区分管理操作与通用 Harness 能力。npm 的 `bin` 对象已经支持一个包注册多个可执行命令，因此不需要为了全局访问而合并两个命令面。

## 2. 决策

同一个 `harnessmith` npm 包注册两个独立入口：

```json
{
  "bin": {
    "harnessmith": "bin/harnessmith.mjs",
    "harness": "bin/harness.mjs"
  }
}
```

- `harnessmith` 只负责宿主 Adapter、安装、接管、状态、恢复、卸载、诊断和 personal overlay 等外层管理。
- `harness` 直接执行同包 `dist/harness.mjs`，负责全部宿主中立 Runtime 命令。
- 删除外层 Runtime 命令识别、参数重排、动态导入、帮助块和转发测试，不提供旧命令回退、弃用分支或过渡代码。
- 外层安装与健康检查需要 Runtime 时，通过包内绝对路径执行 `bin/harness.mjs`，不依赖 PATH 中的全局命令。
- Runtime identity 继续绑定 `name: harnessmith`、包内 template 结构和 `dist/harness.mjs`；不独立发布 `@harnessmith/harness`，也不引入运行时 workspace 依赖。
- 两个入口分别保留现有版本语义：`harnessmith --version` 输出 npm 包版本，`harness --version` 输出 Runtime `harnessVersion`。
- `harness` 独立提供文本与 JSON 错误输出；这不构成旧转发兼容层。

## 3. 一次性执行

`npx --yes harnessmith ...` 只选择外层同名命令。Runtime 必须显式选择包和 bin：

```bash
npx --yes --package harnessmith harness health --json
```

不使用裸 `npx harness`，因为它不能表达 Runtime 来自 `harnessmith` 包。

## 4. 后果

- 命令 owner、help、退出码和发布 smoke 可以直接按两个入口分别验证。
- 旧的 `harnessmith <runtime-command>` 调用会作为未知外层命令失败；调用方必须改为 `harness <runtime-command>`。
- 已安装的宿主指令文件仍由安装器既有所有权规则保护；本决策不新增自动改写、迁移或旧文件兼容路径。
- `harness` 是通用命令名，全局 PATH/shim 冲突属于安装环境前置条件；包内调用不通过该全局名称解析。

## 5. 验证

- 真实 bin 测试覆盖 Runtime 执行、help、文本/JSON 错误和外层拒绝 Runtime 命令。
- preflight 验证双 bin 映射、launcher、独立 help 和内部调用路径。
- package smoke 在离线与显式在线 global 安装中分别验证两个 PATH shim。
- 文档、宿主模板、llms.txt 与 eval fixture 只描述当前双命令契约。
