# 本地工具发现与 Inventory 调研（2026-11-28）

本文是 Harnessmith 维护者的设计研究记录，**不是安装后 Agent 的运行规则，也不进入分发 skill**。
安装后使用的运行契约位于 `template/skills/agent-harness/docs/core/tool-routing.md` 与
`template/skills/agent-harness/docs/references/cli-contracts.md`；后端目录位于
`template/skills/agent-harness/assets/data/tool-catalog.yaml`。

## 已有实现：可以复用什么

| 项目/机制 | 已核实的做法 | 对本设计的启示 |
| --- | --- | --- |
| [`mise doctor` / cache behavior](https://mise.jdx.dev/cache-behavior.html) | 高频路径可用旧缓存而不等网络；remote freshness 另行管理；secret 不入缓存；trust 绑定内容 | 常用 `select` 不扫描；校验/升级、secret 和信任边界分开，不把 TTL 与缓存清理混为一谈 |
| [`direnv` 状态与授权](https://github.com/direnv/direnv/tree/master/internal/cmd) | allow 绑定路径+内容，deny 绑定身份；FileTimes 跟踪 mtime/existence；loadedRC/foundRC 分开 | 变更/消失应触发重证据；拒绝永久信任；上次验证与本次发现都要有明确定位 |
| [`pkgx -Q`](https://docs.pkgx.sh/pkgx/pkgx.md) | 查询某工具是否可运行，而不要求先安装 | `check` 是零安装副作用的能力查询，不把 install 当作发现前置条件 |
| [`which-command`](https://github.com/npmnode/which-command) | 文件系统层 PATH 查询，正确处理 Windows Path/PATHEXT/quoted PATH/cwd | 不自行用 `which/compgen` 或启动每个候选；trusted cwd 和 scope 比“裸 PATH 名字”重要 |
| [VS Code Python Environment Tool](https://code.visualstudio.com/docs/python/environments) | PATH+已知位置发现，标 broken、缓存过期刷新，存 manager ID 而非绝对解释器路径 | 存在≠可运行；本机记录不应冒充可移植路径；环境变化必须可失效 |
| [Open WebUI Tool Search](https://docs.openwebui.com/features/extensibility/plugin/tools) | 名称/短描述常驻，完整工具定义经 `search_tools` 按需加载 | 短结构化索引与按需 schema 优于一次性注入全部工具文本 |
| [ToolUniverse `tu`](https://zitniklab.hms.harvard.edu/ToolUniverse/guide/tu_cli.html) | `list/grep/find/info/test/status`，多种紧凑输出，doctor 查可选依赖 | `list/select/check/record` 与 test/verify 分层；doctor 不应等于默认可用 |
| [MCP `tools/list` + `list_changed`](https://modelcontextprotocol.io/specification/2025-06-18/server/tools) | 列表分页；server 可在能力变化时通知客户端重新 list | 缓存要尊重变更事件，provider 或 schema 改变应刷新，而不是永久信任已确认项 |
| [`tooluniverse`/Hermit 的风险反例](https://github.com/cashapp/hermit/blob/master/docs/docs/usage/management.md) | 某些 which/运行操作会隐式下载或启动依赖 | Runtime 不模仿“探测即安装/下载/启动”的行为，只接受明确证据和用户授权动作 |

`lib/tools/` 与 controller 直接消费分发 catalog；preflight 与 Runtime 复用同一校验/matcher，不另建私有 registry、
向量索引或 agent-loop。小清单采用确定性字段匹配和有界输出，避免把检索错召漏召变成新的失败源。

## 文献与实测：支持什么，不能证明什么

### 工具数量和描述精简

| 来源 | 证据与限制 |
| --- | --- |
| [LongFuncEval](https://arxiv.org/abs/2505.10570) | 工具数增加出现 7%–85% 的性能下降，工具结果变长也造成检索/位置问题；合成 catalog，不能外推为所有模型固定降幅 |
| [RAG-MCP](https://arxiv.org/abs/2505.03275) | 在 MCPBench 小子集、单模型上，top-1 语义检索选择准确率 43.13%，全量注入 13.62%；绝对准确率仍有限，检索召回是天花板 |
| [MCP-Zero](https://arxiv.org/abs/2506.01056) | 2,797 个工具、大量 prompt token 的注册表证明按层级主动检索可大幅减少 token；效果依赖语义检索质量，需要回退 |
| [EasyTool（NAACL 2025）](https://aclanthology.org/2025.naacl-long.44/) | 精简工具文档减少 70.43% token 并在多任务表现良好；说明不只是向量检索，写短且清晰也能降低稀释 |
| [Anthropic Code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp) | 代码 API + filesystem progressive disclosure 的官方案例从 150k token 降到约 2k，同时提示沙箱和资源治理成本；官方工程案例，不是独立 benchmark |
| [ToolGen / ToolSense](https://arxiv.org/abs/2606.12451) | 参数化“工具即 token”在真实/模糊 query 上可能显著失效；新的压缩路线也须保留可读 schema、校验和回退 |

因此，按 capability/scope 精简候选有实证支撑；同时 core Prompt 自身也必须有界。把 catalog 全文换成一份不断增长的
路由文档同样可能伤害任务成功率。小清单不必强行加检索层，错误召回、旧记录和过精简都可能有害。

### 已确认清单和缓存的收益与失效

| 来源 | 可借鉴结论 |
| --- | --- |
| [StableToolBench](https://arxiv.org/abs/2403.07714) | 缓存/虚拟 API 提高了评测稳定性，但模拟响应会偏离真实在线 API；稳定性收益与陈旧风险同时存在 |
| [Gorilla](https://arxiv.org/abs/2305.15334) | 文档检索可适应 API 文档变化、减少幻觉，要求工具定义有刷新和核对的途径 |
| [MCP tool list changed](https://modelcontextprotocol.io/specification/2025-06-18/server/tools) | 缓存必须考虑变更通知、重新 discovery、schema 与输入校验 |
| [Invariant：Tool Poisoning / Rug Pull](https://invariantlabs.ai/blog/mcp-security-notification-tool-poisoning-attacks) | 工具描述被批准后仍可被替换，缓存若不绑定版本/hash/可信来源，会把恶意定义固化；版本和 schema 不匹配时必须拒绝 |
| [MCP Security Best Practices](https://modelcontextprotocol.io/specification/2025-06-18/basic/security_best_practices) | 本地 server 也拥有接近客户端的本机权限，token passthrough、shadowing、session hijack 和 scope 扩张都可形成攻击面 |

所以 inventory 更准确的定位是“有事件更新能力的观测缓存”，不是“已授权工具永久清单”。每次选择后仍以实际任务
成败更新 evidence；实际 provider/runtime 不能仅从 registry 或模型自称推导。

### 本地工具的收益与代价

| 方面 | 证据边界 |
| --- | --- |
| 本机事实和确定性接口 | [SWE-agent](https://arxiv.org/abs/2405.15793) 显示文件/搜索/测试接口和护栏影响 coding 效果；[SWE-bench Verified](https://openai.com/index/introducing-swe-bench-verified/) 也显示 scaffold/环境可以带来巨大差异。它支持精心设计的本机接口，不等于装更多 CLI 就更好 |
| 可执行本地动作 | [CodeAct](https://arxiv.org/abs/2402.01030) 报告可执行 Python 动作相对 JSON/文本动作最高提升 20% 成功率，但依赖安全执行环境 |
| 语义工具并非总占优 | [Does a Language Server Save Tokens for Coding Agents?](https://arxiv.org/abs/2608.13568) 的小样本预印本发现很多任务 grep 更省、LSP 可能收 token 税；引用精度、预热、模型和任务类型改变结果。不要 LSP-always，也不要把 detected 当成检索质量 |
| 隐私/暴露 | [AgBench](https://arxiv.org/abs/2609.38652) 报告 local-only 可消除云 API 成本与敏感暴露，但成功率更低、耗时更长，支持混合而非 local-always；这是对 local model/agent 的测量，不是纯 CLI locality 的隔离实验 |
| 成本/时延和质量 | [Inference Economics](https://arxiv.org/abs/2607.13080) 是一个开发者、两个 28 天的工业案例，本地调试螺旋更多且云 prompt cache 也能显著降价；不等于普遍 TCO 比较 |
| 搭建与维护成本 | [OSWorld](https://arxiv.org/abs/2404.07972)、[WindowsAgentArena](https://arxiv.org/abs/2409.08264)、[WebArena](https://arxiv.org/abs/2307.13854) 展示了真实环境的执行评估价值；SWE-bench Verified/scaffold 也说明环境搭建与版本质量会左右结果 |

**没有发现固定模型和任务下“本地 CLI 工具 vs 托管 API 工具”的直接 A/B 研究。** 隐私、真实本机状态、可重复脚本
是使用本地工具的理由；异构环境、安装与版本维护、索引预热、stale record、权限扩大则是代价。是否利大于弊仍需在
同一模型、同一任务的前后对照中测量成功率、上下文 token、工具调用数、错误选择与未授权副作用，不能由单元测试替代。
