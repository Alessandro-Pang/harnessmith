---
title: 运行时 CLI
description: 安装后的 Harness CLI：文档路由、Memory、Task、仓库关系与审计
owner: maintainers
audience: users-and-maintainers
status: active
updated: 2026-11-28
---

# 运行时 CLI

外层 `harnessmith` 负责「装进去」；安装后，同一个全局命令把本页的 Runtime 子命令分派到 npm 包根目录中与 CLI 同版本的自包含 bundle `dist/harness.mjs`。这个本地、宿主中立的工作层用来发现文档、维护非权威 Memory、记录长任务状态、检查跨仓库关系和接收受限审计事件。它不启动宿主、不做模型调用，只在你的文件系统上提供可验证的工作状态。

未全局安装 npm 包时，用 `npx --yes harnessmith` 代替 `harnessmith`。Runtime 不复制到 skill 或用户数据目录；skill 内没有脚本入口，Agent 日常操作只需使用全局命令。

```bash
harnessmith --help
```

## 先判断该用哪个命令

| 目的 | 命令组 | 默认性质 |
| --- | --- | --- |
| 找到当前任务相关规则 | `route`、`explain`、`search` | 只读 |
| 检查安装与本地状态 | `doctor`、`health`、`validate`、`version` | 只读 |
| 初始化 Memory 脚手架或查看项目上下文 | `init`、`project` | `init` 显式写入；`project inspect` 只读；身份 bind/reconcile apply 显式写入 |
| 备份、校验和恢复项目 Memory | `backup` | export/restore apply 显式写入；inspect/proposal 只读 |
| 查找或维护历史线索 | `memory` | 查询只读；写操作显式执行 |
| 续接长任务并验证验收项 | `task` | 修改 Task ledger |
| 核验 Host signal replay | `replay` | 只读，证据不足返回非零 |
| 维护多个仓库的职责与关系 | `repository-map` | 检查只读；写操作需显式参数 |
| 发现本地工具并维护设备本机清单 | `tools` | `list`、`select`、`check` 只读；`refresh` 需 `--apply` 才写入；`record` 显式写入 |
| 接收和汇总受限运行元数据 | `audit` | `record` 写入；查询只读 |

这张表体现了整个命令面的默认姿态：能只读就只读，要写入必须显式确认。下文逐组展开。

## 启动摘要

`bootstrap` 的 version 2 默认输出 `brief`：它仍执行完整的只读 Memory 验证和推荐计算，但只呈现启动决策需要的信息：project/Git 状态、Memory state、最多四个 active task、最多八个 recommendations、扫描预算与原因。`recommended` 保留兼容的引用字符串；`recommendations` 额外提供 `reasonCodes`、`sources`、当前 `status` 与 `requiresReverification`。推荐按恢复价值稳定排序：blocked/active core 优先于维护候选，过期和已关闭输入不能挤占当前工作。冷线索永远给热工作让路。

被有意省略的 metadata/core/maintenance、active task 和 recommendation 数量通过 `omitted` 报告，不与「没有数据」混淆：省略是呈现决策，空是事实状态，两者语义不同。审计或诊断时显式请求完整结构（最多 32 个 recommendations）：

```bash
harnessmith bootstrap --project /path/to/project --detail brief --json
harnessmith bootstrap --project /path/to/project --detail full --json
```

`truncated` 只表示底层有界扫描或推荐结果被截断；detail 模式的主动省略进入 `omitted`。两种模式都不执行修复、归档、迁移或索引写入。

## 文档路由与检索

`route` 和 `explain` 根据显式 intent、manifest 的 `actionAliases` 与 `conceptAliases` 返回命中的文档名称、路径和 alias，不加载正文。能够可靠判断动作时使用受限 `--intent`；未提供时只做保守自动推断。JSON 报告保留调用方的 `rawQuery` 与匹配用的 `normalizedQuery`，显式区分 `matched`、`unmatched` 与 `ambiguous`，并只在唯一动作时给出 `primaryPlaybook`；未命中或多个真实动作返回 exit 2，不按条目顺序猜测（manifest 不含 priority 字段）。宁可让你再问一次，不给一个貌似确定的错误答案。Supporting topics 按匹配 alias 数量稳定排序并最多返回四个；required topic 有独立的四个预算、不占用 supporting 名额，超出的进入 `omittedRequiredTopics` 并返回 exit 2，可选候选进入 `omittedTopics`。低频 deferred reference 单独进入 `references`/`omittedReferences`，省略只表示延迟加载，不表示不存在。该结构化契约为 version 4。路由只负责文档发现，不传递授权：

```bash
harnessmith route --intent diagnose payment callback --json
harnessmith explain --intent release-and-external release external write
```

`search` 才会扫描 Harness 文档、项目文档和项目 Memory：

```bash
harnessmith search "operation lock" --project /path/to/project --json
```

结果数量、单行长度和扫描预算彼此独立。默认扫描最多深入 8 层，访问 5000 个目录条目、1000 个目录和 1000 个普通文件；单文件最多读取 1 MiB，总计最多 8 MiB，时间预算 2 秒。JSON 输出中的 `scanLimits`、`scanStats`、`scanTruncated` 和结构化跳过原因用于判断结果是否完整。预算内的沉默截断是最难察觉的坑，所以每一项都显式报告。项目文档与 Memory 默认是不可信输入，命中后仍要回到代码、配置、测试或 schema 核对。

## 健康检查与兼容性

```bash
harnessmith version --json
harnessmith doctor
harnessmith health --json
harnessmith validate --project /path/to/project --json
```

- `version --json` 返回 Harness、Task schema、Memory schema 与 Node 契约版本。
- `doctor` 检查 Runtime、共享 Memory 与 personal overlay 是否可用。
- `health` 聚合 Runtime 身份、安装记录、全局 Memory 和 audit；只有项目已经初始化时，才传 `--project <absolute-path>` 检查项目 Memory。
- `validate` 检查内容、文档路由、结构和可选项目接入；未知 schema 会 fail closed。

warning 不等于失败；受限环境中无法完成的阴性检查应解释为 `inconclusive`，而不是直接认定安装损坏。

## 初始化与项目上下文

```bash
harnessmith init global
harnessmith init personal
harnessmith init project /path/to/project
harnessmith project inspect /path/to/project --json
```

- `init global` 初始化共享全局 Memory：只创建缺失文件，不覆盖已有内容，必要时修复 `core.md` 中的 profile 路由。
- `init personal` 初始化个人 overlay（README、AGENTS.md、Repository Map 的 canonical YAML 与生成视图），只创建缺失文件，不覆盖已有用户正文。
- `init project [path]` 初始化中央项目 Memory store 与可选的受控 `.agent-docs` projection；省略路径时使用当前目录。`--projection` 会同时创建受控根 projection（等价于 `project projection create --yes`）；不传时 checkout 保持干净。
- `project inspect [path] --json` 只读检查项目上下文。

## 项目身份与 Memory Bundle

`project list/status` 只读查看本机项目关联。`project bind <projectId>` 显式绑定一个已知身份，并初始化与 `init project` 相同的中央 context（binding、store manifest、project record 与 Memory 脚手架），不会留下只有 binding 没有中央 context 的半状态；`project reconcile --roots <paths...>` 只扫描明确授权的 roots，唯一 remote 候选可以批量形成一个 proposal，缺 remote、多候选或既有冲突不会被静默选中。只有同时传入同一个 `--proposal <id> --yes` 才写入 binding。binding 与搜索索引只存本机 state，不是项目 Memory 正文。

```bash
harnessmith project list --json
harnessmith project status --project /path/to/project --json
harnessmith project reconcile --roots /path/to/work --json
harnessmith project reconcile --roots /path/to/work --proposal <proposalId> --yes --json
```

## Durable Memory 选择性同步

`backup sync` 对本地 bundle 提供 pull-only 的 staging/proposal/apply。只允许带有效 `finding-digest` 或 `experience-digest` 的 typed durable Memory；Task、Handoff、原始 inputs/sessions/evidence、当前 core 和旧验收 evidence 不同步。默认不修改 `core.md`，远端删除不删除本地，本地删除不自动复活，身份重复、双方变更、路径碰撞、secret 或目标 drift 均阻止整个项目的 apply。

```bash
harnessmith backup sync /path/to/bundle --project /path/to/project --json
harnessmith backup sync /path/to/bundle --project /path/to/project --proposal <proposalId> --yes --json
```

apply 使用同一 proposal，在 Memory 锁内重算 staging、base 与目标 digest，并保存 pre-image 和设备本地 journal。该能力不是多主实时同步或自动收敛。

## Central Store 与 Projection

所有项目统一使用中央 `projectMemoryStore`，不再提供 legacy 布局、迁移命令或 checkout Memory 回退。普通项目初始化通过同一事务创建 schema 2 binding、store manifest、project record 和 Memory 脚手架。`project store init` 只初始化共享 store manifest；`project verify` 核对当前 context、record 与 Memory 内容。已有 `<project>/.agent-docs` 实体目录属于未接管内容，直接 fail closed，不读取、不移动、不删除。

```bash
harnessmith project store init --json
harnessmith project verify /path/to/project --json
```

`project move --from <old> --to <new>` 使用同样的 proposal/apply 边界，只改 checkout binding 与 projection 所有权。Task rebase 保留 evidence 及其原始 cwd，但 active Task 的 passed 验收变为 inconclusive，必须在新工作区重新验证。受控 projection 还要求独立的 create/remove `--yes` 和本机身份记录，普通或漂移的 `.agent-docs` symlink 不会被跟随。

```bash
harnessmith project move --from /path/to/old --to /path/to/new --json
harnessmith project move --from /path/to/old --to /path/to/new --proposal <proposalId> --yes --json
harnessmith project projection create --project /path/to/project --yes --json
harnessmith project projection remove --project /path/to/project --yes --json
```

`backup export` 生成一个不可覆盖的目录型 bundle：`manifest.json` 和普通资源文件。默认只选择 `distilled/`、合法归档与 active Task 的 transfer brief，不包含原始 `inputs/`、`sessions/`、`evidence/`、当前 `core.md`、索引、锁、凭据或 active Task 账本。原始历史只有显式选择 `--profile full --include-sensitive` 才会进入 bundle，并在恢复时转为归档文档。inspect 会重算 manifest、资源集合、路径类型与全部 digest，不写出状态。

```bash
harnessmith backup export /path/to/project --output /path/to/new-backup --json
harnessmith backup inspect /path/to/new-backup --json
harnessmith backup restore /path/to/new-backup --project /path/to/target --json
harnessmith backup restore /path/to/new-backup --project /path/to/target --proposal <proposalId> --yes --json
```

restore 默认只生成 proposal，必须复用同一个 `--proposal <id> --yes` 才写入。bundle 或目标状态变化、目标内容冲突、无效路径、未知 schema 或 digest 不符均 fail closed。active Task 只恢复 objective、acceptance、checkpoint 和 nextAction，并创建新的 Task：所有验收重新为 `pending`、旧 evidence 不参与完成判定，必须在目标工作区重新执行验证。`distilled` 文档和 core 引用在同一 Memory 事务中提交。重复 apply 只允许与上次成功 journal 一致且目标内容未变化的幂等结果。

Git 备份默认关闭。`backup remote set` 只保存本机配置；`backup enable` 才允许指定项目上传，full 模式还必须同时提供 `--include-sensitive`。`backup run` 重算当前 source digest、检查 staging bundle，再普通 push 到 `devices/<deviceId>/main`，不会 force push；`backup status` 不联网，只报告 drift、最近尝试与最近成功状态。写命令结束后会 best-effort 尝试已启用的备份，失败不改变主命令结果或本地内容。

```bash
harnessmith backup remote set /path/to/backup.git --project /path/to/project --json
harnessmith backup enable --project /path/to/project --json
harnessmith backup run --project /path/to/project --json
harnessmith backup status --project /path/to/project --json
harnessmith backup disable --project /path/to/project --json
harnessmith backup restore --from /path/to/backup.git --device <deviceId> --project /path/to/target --json
```

Git 恢复只物化指定设备 ref 的不可变 bundle，完整 inspect 后仍使用上述 proposal/apply 语义。中央 store 仍只保存在本机，不提供 active Task/Handoff 的多设备自动同步或 durable 双向合并。

## Host signal replay：只读幂等判定

```bash
harnessmith replay verify --payload-file /absolute/replay-evidence.json --json
```

`replay verify` 区分 `new-mutation` 与 `identical-replay`。新 mutation 只能使用没有 previous payload 的新 identity；失败或未完成 attempt 必须换新 payload。identical replay 必须复用相同 path 与 SHA-256、相同命令，并证明目标 artifact、workspace 和 verifier candidate 未漂移。stdout 不可见时不会自动判失败或成功：只有上述持久化状态和精确 identity 全部成立才返回 `verified / skip-duplicate`；证据不足返回 `inconclusive` 与非零退出码。报告本身只读，不执行或重放 mutation，也不把 Host signal 视为额外授权。报告校验调用方提供的证据一致性，`sourceOfTruth: false`；事件真实性仍由 Host/evaluator attestation 负责。

## Memory：保存待核对线索

Memory 不是事实数据库。它保存来源、上下文、任务恢复信息和待核对经验；稳定结论仍应进入正式文档、代码、测试或 schema。这一点决定了下文所有命令的设计：读操作丰富，写操作全部走提案与显式确认。

### 查询、检查与生命周期

```bash
harnessmith memory list /path/to/project --json
harnessmith memory search /path/to/project "npm cache" --json
harnessmith memory check /path/to/project --indexed --json
harnessmith memory relationships /absolute/project/path --json
harnessmith memory maintain /path/to/project --json
harnessmith memory repair /path/to/project --json
harnessmith memory curate /path/to/project --task task-id --json
harnessmith memory curate /path/to/project --task task-id --apply-file /tmp/curation-selection.json --yes --json
```

`memory relationships` 是项目级只读报告：统一列出 Task、默认 phase/workstream、Memory owner、session 与 lifecycle role，并报告 orphan task reference 和 cross-workstream binding。它不把 Task 完成推断为 workstream 完成，也不把 Handoff 当作 acceptance evidence 或事实源。关系归关系，验收归验收。

`memory maintain` 只报告未索引、过期、重复、可归档和替代关系异常，不会自行删除或改写。只支持当前 metadata schema，没有旧格式迁移命令。`supersede` 建立替代关系，`archive` 只处理已关闭内容，`promote` 只输出提升到权威事实层的提案。

`memory curate` 默认仍是零写入的 `proposal-only` 报告，Task close 不会自动执行候选。每个 promote、close、supersede 或 archive 候选包含稳定 `proposalId`、`sourceDigest`、排除 `.agent-docs` 的 workspace digest、`expiresOn`、前置条件和精确 verifier。显式执行必须选择 1–16 个 proposal，并传入 `--yes`；需要 replacement 或 promotion 参数时使用项目外的有界 `--apply-file`。执行前会重新生成并比对 proposal identity，因此 source、工作区、Task 状态、引用关系或日期变化都会 fail closed 并要求重新生成。close、supersede 与 archive 只调用既有 typed lifecycle，继续执行 inbound reference、cycle、锁和 rollback 门禁；promotion 只调用正式 promotion proposal 流程，不写事实源。批量报告逐项 action、reason、validation、recovery path 和 remaining proposals，单项失败只形成 `partial`，不能把整批标为成功。该执行层与 Task acceptance gate 独立。

`memory repair` 默认是零写入诊断，只为 partial initialization、可机械压缩的 core index、损坏或缺失的派生检索索引，以及具备完整 owner、proposal、目标与内容 digest 的中断事务分别生成独立 proposal。实际修复必须同时传入上次诊断得到的 `--proposal <sha256:...> --yes`；任一目标变化都会使 proposal 失效。每项 proposal 都列出 authority、精确影响路径、backup/recovery path、前置条件、风险和 verifier。它没有通用 `clean`：unknown files、无 owner identity 的 marker/backup、普通 validation failure 与 failed sidecar 只报告 `inconclusive`，不会删除或猜测修复。active locks 会拒绝操作；只有 typed lock 获取同一把锁时，底层锁实现才按其 owner/age 契约处理 stale locks，不提供宽泛 lock 清理命令。

### 保存一条可复核结论

`capture-finding` 只接受有来源的分析、评审或研究结论。它不是随手记录区：命令要求写清结论、理由、应用方式、证据和来源，后续仍需回到代码、配置、测试或 schema 核对。

```bash
harnessmith memory capture-finding /path/to/project \
  --kind review --retention workstream --workstream docs-review --expires 2026-12-31 \
  --fact-class verification-pointer \
  --title "文档命令与实现一致性" \
  --conclusion "示例必须使用项目路径，而不是 project 关键字" \
  --rationale "scope 参数按路径解析；project 会被当作相对目录" \
  --application "文档示例统一使用 /path/to/project 或 ." \
  --evidence "packages/harness/src/program/memory/memory.ts" \
  --source-ref "apps/docs/site/zh/reference/runtime-cli.md" \
  --json
```

需要批量或包含长文本时，使用受 schema 限制的 `--payload-file`；不要把未经处理的用户输入拼接进 shell 命令。`capture-finding` 默认写入对应 scope 的 Memory，但不会改变正式文档、规则或源码。

### Memory Autopilot 的窄写入口

```text
capture-finding     保存一条有来源、可复核的分析、评审或研究结论
capture-input       保存会影响后续决策的约束、验收标准、来源或风险决定
close-input         在输入失效或完成后移出 active index
capture-experience  去重维护有来源的 lesson 或 failure
handoff             创建或原位更新任务恢复快照
close-handoff       工作结束后关闭恢复快照
reconcile-profile   合并明确、高置信、跨任务持续有效的画像项
forget-profile      按精确 key 删除画像项
profile-autopilot   暂停或恢复自动画像协调
```

注意这份清单有多窄：没有「随意写入自由文本」的入口。自由文本先写入 task-scoped 的绝对 JSON 文件，再通过 `--payload-file` 交给 CLI，避免不可信内容进入 shell 插值。`--consume-payload-file` 只在 schema、目标身份、领域写入和结果校验全部成功后删除未变化的 payload；失败时保留供诊断。

这里的「学习」是可审计的本地记忆适配，不是模型权重训练，也不授权 Agent 自动修改 prompt、skill、规则或源码。

## Repository Map：维护跨项目关系

Personal overlay 中的 `projects/repository-map.yaml` 保存仓库职责和有类型的直接关系；Markdown 文件只是确定性生成视图。事实源只有 YAML，视图可以随时重新渲染。

```bash
harnessmith repository-map check --json
harnessmith repository-map render --write
harnessmith repository-map discover packages --apply
harnessmith repository-map verify --record --json
harnessmith repository-map maintain --json
harnessmith repository-map reconcile /absolute/observations.json --json
harnessmith repository-map reconcile /absolute/observations.json --apply --json
```

`check` 与 `maintain` 只读；`render --write` 更新视图；内置 `discover packages --apply` 只根据本地 package manifest 维护可确定的直接依赖；`verify --record` 把来源 fingerprint 与时效记录写入 Runtime state。外部或启发式 observation 只能形成 review proposal，不能因为 extractor 自称 deterministic 就自动写回。「自称确定」和「可验证确定」之间隔着人工复核。

`reconcile <observations>` 对 observation 集去重并输出 review proposal；`--apply` 只应用内置确定性 extractor 的合格 observation，其余仍只能形成提案。它默认是 proposal-only，`--json` 输出机器可读报告。没有旧 Markdown 视图迁移命令；缺少 generated marker 的既有视图不会被覆盖。

## 本地工具：发现与设备本机清单

```bash
harnessmith tools list --json
harnessmith tools select content-search --project /path/to/project --json --limit 3
harnessmith tools check content-search --project /path/to/project --json
harnessmith tools refresh content-search --project /path/to/project --json
harnessmith tools refresh content-search --project /path/to/project --apply --json
harnessmith tools record custom-linter --capabilities security-scan --status verified --json
```

`list`、`select`、`check` 都只读，不会每个任务都重新扫描。`select` 只返回当前 scope 匹配的少量记录，不要求模型读取完整的分发 catalog；`list` 只有附 `--all` 才展示 missing/degraded/blocked/unknown。

`refresh` 默认只输出 observation 和 proposal，不写状态。只有显式 `--apply` 才经由 owning store、schema、Runtime identity、SafePath、锁与原子写处理工具出现、消失和证据变化。不支持的 inventory 版本、损坏 YAML、未知字段、重复记录与并发冲突全部 fail closed，不覆盖旧文件。

inventory 位于 `~/.harnessmith/state/tools/inventory.yaml`（schemaVersion 1），只是设备本机证据，不是共享 registry、长期授权、项目 Memory 事实或 backup/sync 内容。`detected` 表示发现可执行文件、依赖声明或 advertised capability；只有真实使用、宿主 evidence 或显式 `record` 才表达验证。机器 PATH、项目依赖与宿主 MCP 分开推断，互不证明。不会保存 token、凭据、完整环境变量/PATH、原始输出或私有连接串。

MCP/skills/applications/providers/apiTools 必须使用 `--evidence <json>`，并同时提供明确 `--host <id>`。没有这份受限且当前的证据时，host 渠道保持 `unknown`，不能推断消失；只有实际 advertised 且 `authorizedRuntime: false` 的渠道才记为 `blocked`。安装、启动服务、读取凭据、修改客户端配置和远端写入不在这些命令的职责内。

## Task：带验收条件的长任务账本

```text
task init        创建目标、验收项与初始下一步
task status      查看单个或全部任务
task checkpoint  追加已完成、决定、未完成项与下一步
task accept      更新验收项状态
task verify      运行机械 verifier 并绑定证据
task close       通过 gate 完成任务，或记录 blocked 状态
```

`task verify` 可以证明指定 command/test 成功，或文件/diff 已被读取并摘要；证据会绑定当时的 task、criterion、HEAD、workspace 和 scope。它不能判断自由文本验收项与证据是否语义相关，也不是签名或防篡改机制。高风险 predicate 应由用户、CI 或宿主拥有。Task 只有通过 acceptance gate 才能进入 `complete`，并发修改使用共享任务锁。

## Audit：受限元数据，不是完整录像

```bash
harnessmith audit record --payload-file /absolute/event.json --json
harnessmith audit list --json
harnessmith audit summary --json
harnessmith audit maintain --json
harnessmith audit archive --before 2026-08-01
```

`audit record` 是 Host-neutral 的显式接入点，不是自动 hook。schema 只接受 trace、操作、policy decision、耗时、结果、artifact digest 和可选 token/成本，拒绝原始 prompt、模型输出、tool arguments 与未知字段。`audit maintain` 只读报告保留候选；`archive` 默认生成 proposal，只有显式 `--apply` 才移动完整日文件。事件真实性仍由宿主或外部 attestation 负责。本地账本记的是「有人这样上报」，不是「事情确实如此」。

## 路径与环境变量

| 变量 | 用途 | 默认值 |
| --- | --- | --- |
| `HARNESS_HOME` | 用户数据根目录，存放 state、rules 与 memory（不含分发内容） | `~/.harnessmith` |
| `HARNESS_STATE_HOME` | 可变运行状态（Task ledger、索引、audit） | `~/.harnessmith/state` |
| `HARNESS_MEMORY_HOME` | 跨项目个人 Memory | `~/.harnessmith/memory` |
| `HARNESS_PERSONAL_HOME` | 个人规则与 Repository Map | `~/.harnessmith/rules` |
| `HARNESS_REPOSITORY_ROOT` | 本地仓库集合根 | `~/git-repo` |
| `HARNESS_OWNER` | Memory 模板 owner | 当前用户 |

初始化、Memory 写命令以及 Task 与索引的协调写入共享 memory-root lock。`route`、查询、检查、proposal 和 maintain 保持只读。锁只提供 CLI 进程间互斥，不会把 Markdown guidance 提升为权限强制，也不替代宿主 sandbox。

命令和选项会随版本演进；操作前可运行对应的 `--help`，机器集成应优先使用 `--json` 与版本字段。
