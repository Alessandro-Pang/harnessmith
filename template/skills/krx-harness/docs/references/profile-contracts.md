---
title: User Profile Contracts
type: harness-reference
status: active
updated: 2026-12-02
owner: user-profile-memory
---

# User Profile Contracts

这是 `user-profile-memory` 的低频操作参考。普通任务只需要标准文档中的范围、证据和当前状态规则；实现、诊断或
用户明确要求画像操作时，才加载本文件。当前画像只存在于全局 Memory 的 `profile_entries`，命令和 schema 以当前 CLI、测试为准。

## Storage and record contract

全局 Memory root 使用 schema 2 受管布局：目录 `0700`，`metadata.sqlite` 与正文文件在可表达 POSIX mode 的平台为
`0600`。Windows 的 Node 文件 API 不可靠保留 permission bits，因此事务只校验 regular file、非 symlink、内容和大小；
访问控制由 Windows ACL 与宿主负责。这不替代加密、备份治理或宿主访问控制。画像不生成 `profile.md`，
含该文件的旧布局直接拒绝。

每条画像是一个稳定维度 key 的当前结论（UNIQUE(key)），key 必须命中稳定维度注册表；记录字段为
`key`、`value`（不超过 200 字符的当前结论）、`evidence`、`confidence`、`source_ref`、时间戳、
`content_digest`、`parent_content_digest` 与 `revision`。

最多 32 条 active conclusion。达到容量时先更新已有 key；确需新增时返回 capacity 阻塞，不静默驱逐。`observed`
和 `inferred` 在当前 Runtime 只能保留候选，不能自动落盘。

## Stable dimension registry

key 必须命中下表注册表（与 Runtime `dimension-registry` 完全一致）；未注册 key 直接拒绝，不得为同一偏好另造新 key。
项目事实不进入画像维度。

| key | family | 含义 |
| --- | --- | --- |
| identity.current-role | identity | 当前身份与角色 |
| communication.language | communication | 跨任务回复语言偏好 |
| communication.conclusion-first | communication | 结论先行的表达偏好 |
| communication.detail-level | communication | 详略与表格化表达偏好 |
| communication.status-summary | communication | 结果汇报的详略与句式偏好 |
| engineering.library-preference | engineering | 跨项目成熟库选择偏好（如 HTTP 用 got） |
| engineering.review-standard | engineering | 跨项目评审标准 |
| engineering.testing-habit | engineering | 跨项目测试习惯 |
| engineering.module-boundary | engineering | 模块解耦与文件拆分偏好 |
| interests.current-research | interests | 持续研究方向 |
| personal.current-constraint | personal | 长期工作方式与约束（不推断敏感属性） |
| personal.work-style | personal | 长期工作节奏与协作方式 |

### 判别映射（易混淆维度）

同一信号只能命中一个 key。按下表判别，宾语决定归属，不能因出现“验证/测试”字样就归入 testing-habit：

| 信号特征 | 唯一 key |
| --- | --- |
| 汇报/说明/交付结果的详略与句式，如“在交付前说明验证结果”（state verification results before delivery） | communication.status-summary |
| 测试行为本身：何时/做什么测试，如“变更前先跑定向测试”（run focused tests before a change） | engineering.testing-habit |
| 结论先行的表达顺序，如“评审先给结论” | communication.conclusion-first |
| 模块解耦/小函数/文件拆分，如“优先小函数和清晰命名” | engineering.module-boundary |

判别规则：信号宾语是“如何汇报/说明/交付结果”→ `communication.status-summary`；宾语是“测试行为本身”→
`engineering.testing-habit`。因此“在交付前说明验证结果”唯一命中 `communication.status-summary`，不是 testing-habit。

结论先行 vs 评审标准：纯表达顺序（如“以后评审先给结论”）唯一命中 `communication.conclusion-first`；
完整评审标准（同时约定结论、风险与证据三部分的评审输出）命中
`engineering.review-standard`。更新既有 `communication.conclusion-first` 时（例如用户改口，要求评审只保留
关键风险、省去背景说明），capture 管线把这类评审格式/结论更新原位映射到已存在的 `communication.conclusion-first`
（revision + parent digest），不得另造并列的 `engineering.review-standard`；仅当画像已有 review-standard
条目、或信号是完整评审方法（逐项/位置/影响/修复/diff）时才新建/命中 review-standard。

## Read, reconcile and forget

只读查看使用 `krx memory profile-list --json`。它只读 `profile_entries`，支持 uninitialized 空结果，不创建或修改 SQLite/Markdown，不读取旧 profile.md。

更新前读取当前 `profile_entries`，把新信号映射到已有 key；不要先在项目 Memory 建偏好副本。合并顺序是：用户当前
明确表达 > 画像当前条目 > 带时间的 input/episode > 宿主原生 memory > Agent 推断。历史来源保持原样，不改写成并列当前状态。

用户明确表达跨任务默认偏好或纠正旧画像时，使用 local-safe Autopilot，以 `explicit/high` 原位更新；没有新信息不改写。
自动产生的 conclusion 等自由文本先写入 task-scoped 绝对 JSON，再传给单独的 CLI 进程，禁止 shell 插值或试错重试。

```bash
krx memory reconcile-profile \
  --payload-file /absolute/path/to/profile-reconcile.json --json

krx memory forget-profile \
  --key "<stable-key>" --json
```

reconcile payload 只接受 `key`、`conclusion`、`evidence`、`confidence` 和可选 `userDirected`；日期由 CLI 维护。
`evidence` 只接受 `explicit` 或 `observed`，且自动 reconcile 固定要求 `explicit/high`；不得写用户原话、来源说明或其他解释文本。
capture 管线对非 `explicit/high` 的 profile 候选机械返回 `proposed`/`profile-candidate-only`（保留候选、绝不落盘），
writer 也不会把 `observed` 证据升级成 `explicit/high`。
`reconcile-profile` 必须单独执行并带 `--payload-file`、`--json`；`forget-profile` 也单独执行。payload 是封闭 schema
（`key`、`conclusion`、`evidence`、`confidence`、可选 `userDirected`），没有 `expectedDigest` CAS 入口；并发冲突靠
Memory root 锁与 revision 串行化，不提供按 digest 的 compare-and-swap。

自然语言遗忘从已读画像按当前结论唯一匹配：唯一命中才使用 exact 注册 key；零个或多个候选必须报告阻塞并请求澄清，不能猜 key。
即使画像只有一条条目，也不得在无明确维度时猜测并删除这唯一 key；即使条目已被替代，也不能以“无需删除”跳过用户明确的精确遗忘。
`forget-profile` 必须携带明确 key，缺失 key 直接拒绝；非注册维度 key 也 fail closed，CLI 从不自动选择条目。

## Autopilot pause and resume

```bash
krx memory profile-autopilot pause --json
krx memory profile-autopilot resume --json
```

`profile-autopilot: paused` 会机械拒绝自动 reconcile；只有用户明确要求修改画像本身时，payload 才可设置
`userDirected: true` 绕过当次拒绝，且不会恢复 autopilot。暂停时“以后/未来默认……”只是当前 task/thread 指令，不能设置
`userDirected`；精确 forget 不受 pause 阻止，resume 必须由用户明确要求。

## Language and visibility

单次翻译、改写、目标语言或“本次用某语言回复”不是 `communication.language` 的长期证据；自动检测结果不得写入画像。
用户明确要求纠正、遗忘、暂停或恢复时，不发过程通知，只在最终答复报告结果或阻塞。自动 `created/updated/unchanged` 不预告
或复述画像；`proposed/blocked` 只简报阻塞。

暂停时普通偏好只按当前指令执行，答复按用户当前格式要求；默认不复述或承诺偏好，也不提 profile、autopilot 或持久化。
用户请求查看画像时，才完整返回画像内容。画像规则与个人 `AGENTS.md` 冲突时，当前用户指令优先，用户维护的显式规则不能由
Agent 自行改写。
