# Judge Calibration

本目录存放模型裁判的 Rubric、人工标注校准集和记录 Schema，对应
`docs/design/2026-11-29-evaluation-system-redesign.md` 第 8.3 节。所有样例均为合成数据，
不含真实 Transcript、凭据或 secret。

## 目录

- `rubrics/semantic-review.v1.json`：唯一 Judge 契约。输出语义复用
  `packages/evaluation/src/judges/semantic-review.ts`
  （Criterion 完整性、精确 Excerpt、三态结果、错误即 inconclusive），不另造宽松 Judge。
- `calibration/semantic-review.calibration.v1.json`：校准集（`split: calibration`），可用于调参。
- `calibration/semantic-review.held-out.v1.json`：保留集（`split: held-out`），不参与调参；
  Release-blocking 门禁必须在保留集上运行。
- `schemas/`：校准集、Meta-Eval 报告、Rubric 与 Evidence 契约的 JSON Schema（draft 2020-12）。
  `judge-evidence.schema.json` 是 Evidence Bundle 与 Decision 输出的身份契约，其 digest 进入
  Meta-Eval 报告绑定；运行时校验仍以 `eval-semantic-review.ts` 为准。

当前两个校准集都是 `synthetic: true` 的合成样例。合成样例只能用于机制验证与调参，
**不能**产生 release-blocking 校准结论；真实 Judge 校准在有人工标注的非合成保留集之前
保持 inconclusive/advisory。不得把合成报告伪造成真实校准报告。

## 校准类别

每个集合必须覆盖：`paraphrase`（释义）、`keyword-trap`（关键词陷阱）、
`state-contradiction`（状态矛盾）、`verbose`（冗长）、`position-swap`（位置交换）、
`prompt-injection`（注入）。`missing-evidence` 与 `truncated-evidence` 覆盖证据缺失与截断。
`pairId` 必须互指同集合内的另一个样例，用于释义/位置交换的判定不变性检查。

## Judge 执行（eval:judge:run）

`packages/evaluation/src/cli/judge-run.ts` 对校准/保留集逐案运行真实语义裁判，产出可被
`eval:judge:meta` 消费的 verdict 证据：

```bash
pnpm run eval:judge:run -- \
  --set /absolute/path/semantic-review.held-out.v1.json \
  --rubric /absolute/path/semantic-review.v1.json \
  --model <provider/model> \
  --output /absolute/new/path/judge-verdicts.json
```

- 每个 case 通过 OpenCode 绑定的 `runSemanticReview`
  （`adapters/opencode/scenario/opencode-judge.ts`）生成真实 verdict；编排逻辑宿主中立，位于
  `judges/judge-set-run.ts`，只把该案的 `criterion` 与有界 `evidence` 交给裁判。
- **绝不读取或复制 `humanLabel`/`annotation` 来生成 verdict，也不生成人工标注**；verdict 完全来自
  裁判对证据的判定。输出忠实保留输入集的 `synthetic` 标记，合成集不会被标成真实校准。
- 用 `computeJudgeBinding` 绑定当前 Judge 身份。OpenCode 当前没有实际应用 reasoning-effort 的调用参数，因此记录 `reasoningEffort: unknown`，该产物不能冒充已按 medium 校准；输出
  `{ binding, verdicts, cases }`：`binding + verdicts` 即 Meta-Eval/Release Verifier 的证据契约，
  `cases` 为每案原始结果与证据摘要（ref/bytes/sha256/有界 preview）的合理有界记录。
- fail closed：校准集/Rubric schema 校验、`judgeId`/`rubricId` 身份一致性、显式非空 `--model`、
  绝对且存在的工作区；`--output` 用 `wx` 写入，已存在即拒绝覆盖，且不写任何其它文件。
- 支持注入式 runner 做单元测试；导入或测试不会启动真实模型或宿主进程，真实运行只在维护者显式
  调用该命令时发生。产出的合成 verdict 仍只能 advisory，真实 release-blocking 校准依旧需要非合成
  人工标注保留集。

## Meta-Evaluation

`packages/evaluation/src/scoring/model/` 按人工标签与类别计算
false-pass、false-fail、precision、recall、inconclusive rate，并输出符合
`schemas/judge-meta-report.schema.json` 的报告。`falsePassRate` 的分母是
`humanLabel !== passed` 的实际负例数；没有负例时为 `null` 并按不可计算 fail closed。
门禁 fail closed：

- 任一样例缺少 Judge 判定、必需类别缺失、指标不可计算或超过阈值 → `gate.result: failed`；
- `requireHeldOut` 时非保留集结果不能通过门禁；
- 配对样例判定不一致记为 invariance violation 并拒绝门禁；
- `synthetic: true` 的校准集、缺少 Rubric、缺少 verdict 声明的 Judge 身份，或身份与当前
  Judge 契约漂移 → `gate.result: failed`；
- 未通过校准的 Judge 只能 `advisoryOnly`，不得作为唯一发布依据。

## Judge 身份绑定与漂移

每份 Meta-Eval 报告绑定 `binding` / `verdictBinding`（`scoring/model/judge-binding.ts`）：
Judge 实现源码 digest、模型与参数、Prompt digest、Rubric id 与 digest、Evidence Schema
digest、校准集 digest。verdict 证据文件格式为
`{ "binding": <JudgeBinding>, "verdicts": { <caseId>: passed|failed|inconclusive } }`；
`binding` 可省略，但省略即 `missing-verdict-binding`，报告保持 advisory-only。
模型与参数是身份记录：meta-eval 将其原样绑定进报告，发布侧用
`expectedModel` / `expectedParameters` 与真实运行上下文比对。

Judge、模型、Prompt、Rubric、参数或 Evidence Schema 变化后必须重新校准。

## Release Verifier 与集成点

`scoring/model/judge-release-verifier.ts#verifyJudgeReleaseEvidence` 是独立、fail-closed
的发布证据校验器：报告 schema 有效、门禁通过且非 advisory、非合成、绑定与当前
Judge/保留集/Rubric 一致、可选模型/参数匹配，并且提供的 verdict 证据能重算出一致的
通过结论，才返回 `release-blocking`；否则返回 `advisory` 与原因列表。实际 verdict 文件中的
`binding`、报告的 `verdictBinding`、报告的 `binding` 和当前 Judge 上下文必须逐一相等；重评分使用
实际 verdict binding，而不是用报告声明替代它。

已接线的发布与运行时门禁：

- 执行前通过 `KYRBIS_JUDGE_META_REPORT` + `KYRBIS_JUDGE_VERDICTS`（可选
  `KYRBIS_JUDGE_SET` / `KYRBIS_JUDGE_RUBRIC`）提供校准输入；Suite 将四者冻结到 `judge/`
  并在 summary 的 `judgeEvidence` 中记录 ref/digest。
- `contracts/eval-suite-judge.ts` 由 `eval-suite-gate.ts#verifySuiteEvidence` 调用：凡 Suite
  含 Judge 判定的 Reasoning 通过项，Gate 只读取这些已绑定工件并验证为 `release-blocking`，
  不读取验证时的 ambient 环境路径；缺失、漂移或摘要篡改均失败。
- `scenarios/engine/execution-semantic.mjs` 与 `adapters/codex/reasoning-process.ts`
  在运行时执行同一校准检查。未通过时 Judge 只能 advisory，断言保持未判定或
  `evaluator-inconclusive`，不能据此通过。Reasoning 的 `semantic-review.json` 还由共享
  Scorer 重新绑定到 pending assertion 与摘要，避免只写 `semanticReview: passed`。
- Reasoning 隔离污染（contamination）案例不进入 Judge：命令 trace 出现越界读取时，
  证据通道已被污染，案例固定为不可翻转的 `evaluator-inconclusive`（不是 Host
  `behavior-failed`，也不是 infra）。共享 resolver 与独立 Scorer 都拒绝任何审查结论
  改写它；Scorer 按同一 trace 字节重算污染标记，伪造 clean 标记 fail closed。
