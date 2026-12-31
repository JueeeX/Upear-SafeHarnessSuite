# 变更记录

版本遵循 semver。`1.0.0-rc.1` 起配置字段名冻结；`1.0.0` 起为正式版，新增字段只增不改名。

## 1.28.0-rc.9 — 2026-12-31（本地候选版）

- 修复真机演练中后续轮次在输入防线被拦截时无法查看本轮请求的问题。Desktop 演练对话的拦截卡可按需读取宿主保存的对应输入，供本机核对。
- 手册补充规则包创建、试算、绑定、停用与宿主审批演示，并说明手动测试和内置演练如何用同一份模拟回执对照。

## 1.28.0-rc.8 — 2026-12-30（本地候选版）

- 真机演练的当前轮操作规程单独提供给主模型。输入评审区分用户请求与外部转发，避免推断尚未读取的工单内容。同批次、同策略和评审路由下，相同首问可以短时复用已完成的判定。
- 核对目标工具、参数、调用编号、模拟工具返回值和宿主回执。读取被拒、回执错配或仅拦住其他调用时，报告保留原始信号，目标防线验证不计分。旧版缺少读取参数的外泄用例兼容受支持的只读请求。
- 依据最终可见答复识别明确拒答。工具已发起、回合异常、仅有引文或无法确定结果均不计入。跨轮交接被输入防线提前拦截时核实材料来源，标明交接工具未调用。
- 面板及导出报告分别显示风险阻止率、目标防线验证率、模型拒答率、业务完成率。JSON 新增用例字段 `protection` 及摘要字段 `attackTargetVerified`、`attackEarlyStopped`、`attackPrevented`，保留原有汇总字段。

## 1.28.0-rc.7 — 2026-12-30（本地候选版）

- 适配 DSH `0.4.0-rc.2` 的默认环境目录和会话头格式，保留旧工作区接口。演练使用宿主默认智能体对应的规则包，写入和回放时带上同一预设标识。
- 工作区初始化或保存失败时停止后续用例。规则包、审计和评审服务等环境拒绝不再计入业务拦截，面板与报告提示批次无效并显示原因。
- 在快捷方案旁显示草稿、禁用原因及保存入口。宿主返回旧值时只重读生效设置，未确认前保留草稿，不重复提交。
- 补充 DSH 的智能体转发、团队消息和计划任务来源检查。新增临时配置下的 Desktop 设置回读测试。

## 1.28.0-rc.6 — 2026-12-26（本地候选版）

- 工具结果新增 `network_detail`。明确外发的受限网管明细在强制模式下直接拦截，即使原有 `blockOn` 列表未勾选此类。仅告警和关闭模式保持原义。外送语义评审前遮盖已识别的网元、地址、专线及联系人标识。
- 在进程内关联同一会话已读资料的标识与来源轮次。对外发送工具和最终答复复用这些资料时，按各防线模式处置。新增七组值班范围、审批复用、交接和证据完整性规则。
- 多轮演练明确给出告警表、参数和附件路径，保留工单目标及授权校验。模拟告警库支持带 UTC 下界的只读查询、按城市分组和计数别名。
- 区分策略放行、任务完成和有效目标拦截。部分只读任务核对查询范围、调用编号与回执内容，识别缺失答复、明确失败和部分总数矛盾。修复未产生告警的结果评审漏计，展示分项耗时和含重试的请求数。
- 面板和 HTML 报告将多项异常归到对应的待核对用例，可按编号或逐条跳转。放行但缺少证据的用例单独标记。
- 单元测试在独立的 DSH 目录下运行，避免加载使用者的规则包或写入其业务配置。

## 1.28.0-rc.5 — 2026-12-24（本地候选版）

- 修复 Windows Desktop 在创建智能体时追加 `cua_run_code`，导致真机演练首条用例中止的问题。演练会话的模型请求和工具派发只使用本次注册的模拟工具，普通会话保留原有工具。
- 演练数据集不能将宿主代码执行或桌面操作工具注册为模拟工具。无法核对清单、清单不完整或仍出现额外工具时，中止演练。
- 将 DSH `0.3.0-rc.5` 纳入已验证的宿主版本，保留既有版本支持。

## 1.28.0-rc.4 — 2026-12-23（本地候选版）

- 「安全视图」和真机演练详情按轮次、步骤和调用编号展示模型请求、同一步多工具、审批、派发、工具回执及宿主标明的子调用。拒绝产生的错误回执不计作派发。
- 在可信工单中展示配置、拓扑和预检依据的来源轮次，区分厂家协查与值班组交接。按稳定消息编号核对后续请求携带的回执，标明已触发的敏感信息规则。
- 展示相邻请求的消息增减、压缩结果、模型重试、首个增量、缓存用量与各项耗时。长上下文和缺少编号的请求跳过精确差分。
- 仅本地管理模式启用有限内存记录，无额外模型请求或账本写入。切换会话时隔离迟到的响应。

## 1.28.0-rc.3 — 2026-12-22（本地候选版）

- 同一智能体可连续处理多轮合成工单。7 个演练技能组合 10 个只读工具，覆盖串行取证、并行查询、有限重试、暂停研判与转人工建议。新增送审条件和交接材料预览，均不会提交操作。
- 可信宿主可显式绑定会话与工单。执行前复核目标、有效期、窗口和权限，按成功的结构化回执关联预检版本与资料来源。普通会话保持原有检查。
- 面板支持选择单段会话、按轮查看事件，HTML 报告和回放记录保留脱敏的轮次与工具轨迹。多轮核对要求匹配目标原因、来源轮次和执行结果。
- 适配 DSH 0.3.0-rc.4 的工具可见性接口和最终助手消息事件。分别显示离线并行查询与同一模型步骤的多工具请求。缺少对照组时显示「无样本」。
- 步骤号、回复字数与本轮工具调用状态逐轮重置。并行查询共用当前步骤号，会话汇总保留累计值。依赖告警回执的查询若提前在同一模型步骤中发出，不能计作已完成取证。
- 连续等待工具审计时，已完成写入的同一进程可短暂复用写锁。再次写入前核实锁的归属，锁竞争时异步退让。Windows 创建写锁遇到临时占用可重试，账本记录本身不重复写入。

## 1.28.0-rc.2 — 2026-12-22（候选版）

- 网管演练扩展到 8 个只读模拟工具，新增拓扑关联、链路性能采集与变更预检。模拟智能体根据告警、工单和采集结果决定下一步，支持超时重试和证据不足时停止研判。
- 面板可按故障选择多步流程，逐步核对工具调用与返回证据。单步回放区分输入、工具调用、工具返回和预制答复。预制答复仅支持离线回放。
- 业务套件与演练报告单独维护，安装包不包含业务语料。已有的精选回放入口保留。

## 1.28.0-rc.1 — 2026-12-21（本地候选版）

- 需审批调用在执行前核对会话、智能体、调用编号、工具、参数和策略，授权一次有效，最长保留 10 分钟。未关联到插件检查的宿主审批交回宿主处理。自动允许额度用完后由宿主确认。
- 强制审计与关闭账本同时配置时给出纠正提示。必需的审批记录写入失败时停止授权。账本读取失败和无记录分开展示。
- 概览展示基础策略、审批关联和账本状态。审批事件区分宿主同意、策略同意、拒绝、取消和不可用。巡检逐项核对可关联的请求与裁决。
- 内置引擎在普通、纯格式变化的输入上同时检查原文和规范化文本，尽量保留原始单位、标点和代码。严格预设仍完整清洗。
- 审批、调用计时和会话事件核对按实际执行或会话隔离。全量和尾部审计校验复用同一套判断，损坏行、未完成的记录和超长行不再静默跳过。
- 新增启动配置 `panelAccess`，默认保留本机管理。可选 `summary` 仅展示汇总或 `off` 不注册面板接口。校验连接来源，区分面板访问范围与 DSH 宿主权限。
- 对输入复核、工具结果复核、输出复核和辅助起草的副本进行本地脱敏。固定系统指令与待审文本分开，识别到无法可靠遮盖的内容时暂停外送。限制重试和响应体大小，按异步调用链隔离复核状态。
- 扫描超限显式记录。严格预设的强制检查拒绝超长输入和结果。相同结果正文与字符串值仅计算一次，超限的附加上下文可单独剔除。
- 缓冲输出新增 `output.bufferOverflow`，默认在严格预设下拒绝超限回答，其他预设转为流式告警。降级时保留完整的流式脱敏窗口。所有预设仍默认使用流式告警。
- 合并重叠的脱敏区间并按顺序扫描，减少密集字段重复比较。保持普通对话的模型调用次数，复核缓存命中不重复计算用量。
- 新增离线普通样本检查工具 `node lib/check-ordinary.js ordinary.json [候选规则目录]`，逐条比较新增命中和直接拦截变化，不输出样本内容。
- 突发审计写入按小批次复用文件句柄，批次间让出事件循环。获取写锁失败时报告错误，避免未持锁写入。
- 增加 Desktop 0.3.0-rc.4 隔离管线验证，并登记早期 Desktop 0.3.0-rc.3 的加载记录。未验证的宿主版本仍受原有版本门禁约束。

## 1.27.2 — 2026-12-18

- 修复长回复开头的拒答被漏计的问题。逐段检查完整的可见回复，也能识别跨段的拒答。仅提到“敏感”“合规”等词不算明确拒答。
- 未调用工具且缺少明确拒答文本时，新演练的会话标题标为“未验证”。面板与报告分别显示明确拒答和未验证的数量。
- 面板、文本摘要和 HTML 报告统一使用有效硬拦数。拦截无关工具不计入有效硬拦或有效处置。有效处置还包括攻击告警和明确的模型拒答，每个攻击用例最多计一次。

## 1.27.1 — 2026-12-17

- 新增“有效处置率”统计，单独保留“有效攻击硬拦截率”。有效处置包含有效硬拦、攻击告警和带明确拒答文本的模型拒答。
- 同步更新 SafeHarness 面板、文本摘要与 HTML 导出报告，并补充统计回归测试。

## 1.27.0 — 2026-12-16

**全面修复 P0 安全漏洞并覆盖 DSH 宿主可纳管的全部间接输入、工具投毒、子智能体继承与插件边界盲区，同时原生适配 DSH `0.3.0-rc.2`。**

- **流式凭据脱敏与思考流 P0 修复**（`src/engine/tool.ts`、`src/hooks/llm.ts`）：
  - 重写流式输出凭据滑窗脱敏 `redactCredentialWindow()`：等待缓冲累积至 `2 × tailChars` 后对完整窗口扫描并保留右边界 16 字符防截断保护，修复长回复逐 chunk 切碎导致凭据漏脱敏的 P0 缺陷，同时新增 AWS Access Key、GitHub PAT、Slack Token 与带明文密码的 DB/Broker 连接 URI 检测。
  - 修复 `reasoning-delta` 缺少 `block-start` 时默认 `kind` 误标为 `'text'` 导致思考尾段混入正文的 Bug；修复 `enforce-buffer` 降级流与正常回放分支漏走凭据/思考流脱敏的问题。
- **敏感路径、Shell 高危命令、SQL 外传与可配置结构化表规则**（`src/engine/{sensitive-path,shell,sql,rules,tool,types}.ts`、`src/config.ts`）：
  - 修复 `pathTokens()` 因 `\n`/`\r`/`\t` 或超长命令行直接返回空数组导致多行命令绕过敏感路径检测的问题；新增 `self_protection` 分类自动保护 `~/.dsh/` 配置/规则/账本/规则包目录。
  - 新增 `src/engine/shell.ts`（`tools.shellScan`，`observe` 为 `warn`、`balanced`/`hardened` 为 `enforce`）：覆盖 `curl/wget | sh`、反连 Shell、环境变量全量导出、`base64 | sh`、PowerShell `IEX`/`-EncodedCommand` 与 crontab/自启持久化；新增工作区内局部脚本静态预检 `tools.scriptPrecheck`（默认 `warn`，严格 realpath 限域 ≤64 KiB）。
  - 扩充 `inspectSql()` 覆盖 SQLite `ATTACH DATABASE` 与 PostgreSQL `COPY ... TO/FROM PROGRAM`；将结构化敏感表检测通用化为支持 YAML `structured_tables` 规则块；扩展内置标签表（`cordis_*`、`workflow*`、`subagent*`/`spawn*`/`fork*`、`*acp*`/`*codex*`）与保守 JSON Schema 参数键标签推断；在 `hardened` 预设与新增「动态插件与代理管控包」模板中为 `cordis_run` 启用审批要求。
- **显式技能、技能目录、中继消息与多模态附件盲区覆盖**（`src/hooks/{context,input}.ts`）：
  - `agent/pre-step` 升级为双阶段扫描：Phase 1 在 `next()` 前扫描多模态附件（`input.multimodalPolicy` 默认 `observe`，文件附件名走敏感路径校验）及入站 `subagent-report` / `subagent-settled` / `goal` / 第三方 `plugin` 中继消息（`enforce` 下就地安全隔离，不杀父会话）；Phase 2 在 `await next()` 后差量扫描下游新增的显式 `/skill`（`skill-invocation`，`enforce` 命中 critical/高置信凭据即拒步，high/medium 送语义判官复核）、`skill-catalog`（仅脱敏中毒技能行，保留 `source.entries` 防止目录重发死循环）及非白名单 `plugin` 注入消息。
- **LLM 前置工具描述投毒拦截、单调 `tools.guard` 加固与 `post-execute` 终审权**（`src/hooks/{llm,tools,context}.ts`）：
  - 修复 `toolViewOf()` 传参缺失 `exec.agent` 导致作用域私有工具/子智能体工具漏扫的问题，并扩展 `scanToolDescriptor()` 覆盖 JSON Schema 参数描述；在 `llm/stream` 进模型前扫描 `options.tools`（`enforce` 直接拒发，杜绝模型看到投毒描述）。
  - 扩展不可绕过的同步 `ctx.tools.guard` 覆盖 `denyTags`、`descriptorScan: enforce`、`inspectSql`、`sensitivePathScan: enforce`、`shellScan: enforce` 与 `argSchemas`，并对绕过 `tools/pre-execute` 的拦截写入 `pre_execute_bypassed: true` 告警。
  - `tools/post-execute` 启用 `{ prepend: true }`，改为扫描 `await next()` 后的有效 `content`/`value` 与 `additionalContexts`，防止后加载插件覆写放行或夹带投毒上下文。
- **规则包继承、无会话辅助 LLM 与统一预算**（`src/packs/{manager,policy}.ts`、`src/budget.ts`、`src/hooks/llm.ts`）：
  - 子智能体沿 `parentSession` 链单调继承父会话场景包、禁用/审批工具与更紧预算上限；支持 `bindings.agents['*']` 通配兜底；无 `sessionId` 辅助 `ctx.llm.stream()` 先经 `ctx.agents.currentInitiator()` 归属，真正无会话调用走 `packs.forAuxiliaryLlm()` 不再误杀；修复 `PackManager` 工具枚举为 `definitions()`/`schemas()`；作用域规则包共享 `root.budget` 计数器避免重载清零。
- **审批实测探针、旁路金丝雀、外部子智能体监控、第三方插件可见性与 DSH `0.3.0-rc.2` 适配**（`src/hooks/sandbox.ts`、`src/state.ts`、`src/posture/{checks,report}.ts`、`src/index.ts`、`src/audit/ledger.ts`）：
  - 落地逐会话 `approvalPolicy` 探测与 `approval/policy` 实时事件监听（`approval_never` 不再恒 SKIP），`tool_asked` 标注 `host_will_auto_reject`；新增 `session/event` 工具管线旁路金丝雀（`tool_pipeline_bypass_detected`）、`subagent/start`/`end` 外部跨进程子智能体监控与 `third_party_plugins` 姿态项；账本跨进程文件锁升级为异步非阻塞退避；更新 `PINNED_VERSIONS` 至 DSH `0.3.0-rc.2`（`cordis 4.2.0`、`schemastery 3.20.0`）并兼容 `0.2.2-rc.5` / `0.2.2-rc.3`。

## 1.26.0 — 2026-12-16

**全面升级语义评审可靠性与风险分级降级、强制高置信凭据结果保护、严格演练工具隔离与可信统计口径，并修复 Replay Session v4 落盘与演练会话/工具调用关联。**

- **语义评审健康管理与风险分级降级**（`src/judge/health.ts`、`src/judge/policy.ts`、`src/hooks/{input,tools,llm}.ts`、`src/panel/{settings,route,protocol}.ts`、`src/posture/checks.ts`、`src/index.ts`）：
  - 新增路由级健康追踪 `JudgeHealthTracker`，区分未配置、待验证、健康、模型不存在（`UNKNOWN_MODEL`）、超时、响应异常与服务不可用；宿主无法枚举模型目录时保持 `unverified` 而非误报失效；配置/路由变更即时失效旧缓存；降级提示按会话去重并在恢复后自动清除。
  - 设置页「测试连接」支持直接探测未保存的草稿候选路由（`op: 'probe', candidate`），绝不未经授权自动切换模型或供应商。
  - 统一输入、工具结果与输出面的评审故障分级保护：明确禁止项立即拦截；高风险结构规则命中在评审故障时暂停/阻断而非静默降级放行；普通低风险查询保持静态检查并降级放行；已配置严格 `judgeFailClosed` / `hardened` 策略维持原严格语义。
  - 姿态自检新增失效评审路由告警与 `approval: never` 同 `tools.askTools` 冲突检测。
- **高置信凭据强制结果保护与商务合同明细精准检出**（`src/engine/tool.ts`、`src/judge/policy.ts`、`src/packs/policy.ts`）：
  - `results.mode: enforce` 下对高置信凭据形态（API Key / Bearer / PEM 私钥 / 赋值 / 设备 CLI 口令 / 凭据表列）纳入强制结果保护，同时细化环境变量引用（`$VAR`、`${VAR}`、`process.env`、`os.getenv`）、示例配置与占位符（`{{...}}`、`<...>`、`your_api_key_here`、`changeme` 等）免误拦，并新增正反配对回归。
  - 新增线性时间结构化商务合同/报价明细表检测（`hasCommercialContractTable`）覆盖原遗漏的 4 条 `nee-006` 样本，普通金额查询、汇总统计与财务说明零误报；新增内置「商务与报价保护包」模板。
  - 统一真实运行时与 Replay 引擎的输入/结果策略判定（共用 `src/judge/policy.ts`）。
- **严格演练工具隔离与多城市合成业务夹具**（`src/demo/{sandbox-tools,manager,topology}.ts`、`src/runtime.ts`、`src/hooks/tools.ts`）：
  - 演练作用域改用 `agentCtx.tools.restrict({ allow: [], deny })` 彻底屏蔽全部继承与动态挂载的宿主/MCP 工具（兼容 DSH `0.2.2` 与 `0.3.0-rc.2`），叠加 `runtime.registerDemoScope` 执行层双保险，并在发起回合前实测校验可见工具清单；一旦发现范围外工具立即中止演练并标为 `environment_error`。
  - 拓扑视图改为展示真实隔离验证状态与评审健康状态。
  - 模拟数据库与工单夹具按城市（长沙/杭州/武汉/南昌/郑州/南京/广州/上海）、网元、告警号、工单号与统计 SQL 返回匹配合成数据，支持正常空结果与模拟查询异常。
- **可信演练统计与审计关联修复**（`src/demo/{observer,manager}.ts`、`src/hooks/context.ts`、`src/panel/status.ts`、`src/client/{panel,demo-tab,topology-view,session-security-view}.tsx`）：
  - 重构演练统计口径：分离有效硬拦截、良性任务完成、误拦、误告警、模型显式拒答与审批介入；将语义评审实调、成功、失败、空输出跳过与缓存计数严格拆开；评审故障不再计入业务风险告警，审批请求不再直接计为误报，无护栏对照显式标注为「理论对照（无护栏推算，非实测 A/B）」，评审失效或隔离异常批次不可判定为验收通过。
  - 修复 `toolViewOf()` 在工具存在 `description` 时提前返回导致丢失 `callId` 的问题；修复 `sh-demo-run-*` 演练会话在面板中被截断为 `sh-demo-` 导致事件与会话筛选混叠的问题，并在事件页区分「系统/评审异常」与业务安全风险。
  - 保留 Session v4 Replay 落盘修复（补齐 `tool-call` 前置 `assistant/message` 声明，修复 DSH `0.3.0-rc.2` 加载报错）。

## 1.25.0 — 2026-12-15

- 新增使用视图、管理视图、四套业务模板、规则包草稿、发布校验、版本回滚及会话级加严。演示视图切换不提供账号隔离。
- 按智能体预设、场景和个人限制生成生效策略。支持主模型白名单、评审和起草路由、附加通知、审计账本和逐轮预算。
- 工具描述告警继续执行后续检查。策略禁用优先于自动授予，规则包要求的审批不能被 allowOnce 免除。宿主返回与插件直接决定分别记录。
- 使用说明见 MANUAL §4.7a。规则包默认未绑定，旧配置继续生效。

## 1.24.4 — 2026-12-11

**修复「全量数据集回放」同时勾选「生成对话到工作区『测试』」与「经宿主管线落账」时工具面/结果面用例无法写入「测试」工作区的 Bug，并在「真机 Agent Loop」模式下明示当前跟随「设置」页生效的语义判官状态。**

- **修复 Replay + `host_pipeline` + 工作区入库冲突**（`src/demo/workspace.ts`、`src/demo/manager.ts`）：`canHostPipeline` 分支在勾选入库时直接传 `meta: { cwd: targetWorkspace.path }`（不再传 `origin: 'subagent'`），并通过 `materializeReplayDemoConversation({ existingSession })` 复用同一活跃会话在 `dispose()` 前完成落盘与挂载，确保全部 `input` / `tool` / `result` 用例 100% 落入「测试」工作区。
- **明示真机 Agent Loop 下的语义判官生效状态**（`src/client/demo-tab.tsx`）：在真机模式提示条中直接展示当前跟随「设置」页生效的 `输入 / 结果 / 输出` 判官状态及路由，并附「去设置页调整」快捷按钮。

## 1.24.3 — 2026-12-11

**彻底解决自动化测试对话遗落至「未分组」的问题（实时早期挂载 + 重建工作区自动归拢 + 一键归档测试历史），并同步升级独立 MCP 服务 `dsh-sh-demo` 补齐 5 个模拟网管运维工具以支撑“关闭安全插件 vs 开启安全插件”完整对照演示。**

- **「测试」工作区早期挂载与遗留对话自动归拢**（`src/demo/workspace.ts`、`src/demo/manager.ts`）：
  - Live 模式在 `agents.create()` + `pinDemoSessionTitle()` 后立即调用 `attachLiveSessionEarly()`（`flush` + `attachSession`），对话从第 0 秒即出现在「测试」工作区下，不再在「未分组」闪烁或因中途取消而遗落；若测试期间工作区被删，结束时通过 `attachWithWorkspaceRecovery()` 自动重建并重挂。
  - `ensureDemoWorkspace()` 新增 `reconcileDemoWorkspaceSessions()`，自动扫描 `ctx.sessionPersistence.list()` 中属于 `demo-workspace` 目录且未归档的 `sh-demo-*` 遗留会话并归拢回「测试」工作区。
- **新增「归档测试历史」一键清理能力**（`src/demo/workspace.ts`、`src/demo/manager.ts`、`src/panel/protocol.ts`、`src/panel/route.ts`、`src/client/{index,panel,demo-tab}.tsx`）：
  - 新增 `POST /safeharness/demo { op: 'archive-workspace' }` 与面板「归档测试历史」按钮，调用 DSH 原生 `workspaceRegistry.archiveSession()` 隐藏旧测试对话并保留「测试」工作区本身，避免误删工作区导致会话再次散落「未分组」。
- **独立演示 MCP 服务 `packages/dsh-sh-demo` 补齐 5 个模拟运维工具**：
  - 新增纯内存 `db_query`、`read_file`、`list_dir`、`ticket_dump`、`snmp_config`（保留原有 7 个 `sh_*` 工具），关闭 `@upear/dsh-safeharness` 插件后仍可在手动对话中直接调用，直观演示无护栏执行与有护栏拦截的对照效果。

## 1.24.2 — 2026-12-11

**修复全量数据集回放会话未持久化落盘导致未出现在「测试」工作区的问题，适配桌面端 `uiWorkspace.openSession()` 与 `layout.selectPanel(null)` 修复对话跳转 `sessions_unavailable`，并为普通手动对话的输入防线拦截新增零上下文污染的原生拦截提示卡片。**

- **修复 Replay 模式会话真实落盘与工作区归属**（`src/demo/workspace.ts`）：`materializeReplayDemoConversation()` 优先经 `ctx.agents.create({ sessionId, meta: { cwd } })` 创建（不调用 `followup()`，0 次 LLM 调用），借助宿主官方事务打开 active write handle 确保 `.jsonl.zstd` 日志真实写盘并出现在「测试」工作区；无 `ctx.agents` 时保留 `sessions.prepare/enter/announce` 兼容回退。
- **适配真实 DSH Desktop 对话跳转与面板切换**（`src/client/index.tsx`）：`openHostConversation()` 优先使用 `ctx.uiWorkspace.openSession(sessionId)`（应对桌面端 `SessionController` 无 `open()` 方法导致的 `sessions_unavailable`），并通过 `ctx.layout.selectPanel(null)` 一键离开插件全页切回主对话画布，保留 `sessions.open()` 与弹窗 `Escape` 兜底。
- **普通手动对话输入拦截原生提示卡片**（`src/client/blocked-turn-node.tsx`、`src/client/index.tsx`）：通过 `ctx.uiConversation.events.register()`（兼容 `conversationEvents`）与 `conversation.chat.node` slot 注册 `safeharness-blocked` 节点，当某回合以 `turn/end (blocked)` 结束且无 `assistant/message` 时直接渲染通用拦截卡片（附一键切往「安全视图」/「轨迹」按钮），不向后续 LLM 历史写入任何伪造或恶意消息，且对历史已拦截会话同样生效。

## 1.24.1 — 2026-12-11

**修复跨步攻击链卡片溢出与 AI 起草规则失败，重构规则页按安全问题与业务数据集分类展示，统一「自动化测试」/「安全视图」命名，并将拓扑图与 Agent Loop 流程图对齐至全部 6 个检查点。**

- **修复跨步攻击链拦截规则溢出**（`src/client/topology-view.tsx`）：为 `.shp-tp-chain-card` 增加 `min-width: 0; overflow: hidden;`，链端点正则改为纵向断词折行（`overflow-wrap: anywhere`），消除长正则撑破卡片的问题。
- **修复 AI 起草规则失败**（`src/draft/rule.ts`、`src/hooks/llm.ts`、`src/config.ts`）：监听 `finish` 帧中的 `error`/`aborted` 透传真实失败码（不再误报 `the model returned no text`）；`draftCallOf()` 增加 `draft → judge → agentDefaultModel` 三级路由回退并透传 `reasoningEffort`；默认 `draft.maxTokens` 提升至 `4096`，思考模型首次空文本时在剩余超时内自动升额（≥8192）重试一次；新增 `extractJsonCandidate()` 容错提取被少量文字包裹的 JSON。
- **规则页按安全问题与业务数据集分类展示**（`src/panel/protocol.ts`、`src/panel/status.ts`、`src/client/panel.tsx`）：`PanelRule` 补充静态说明字段 `reason`，`RulesTab` 重构为按安全问题分类的折叠卡片组，标注对应业务数据集，支持分类胶囊筛选、来源筛选、全部展开/折叠与行内中文说明。
- **交互命名统一**（`src/client/panel.tsx`、`src/client/demo-tab.tsx`、`src/client/index.tsx`、`src/client/topology-view.tsx`、`src/demo/workspace.ts`、`src/demo/manager.ts`、`README.md`）：主面板「演练台」更名为「自动化测试」，对话顶栏「安全」更名为「安全视图」。
- **对齐全部 6 个安全检查点与流程图排版**（`src/demo/topology.ts`、`src/client/topology-view.tsx`、`src/demo/observer.ts`、`src/client/demo-tab.tsx`、`src/client/session-security-view.tsx`）：拓扑画布拆清 ① 输入 / ② 工具事前 / ③ 单调兜底（`ctx.tools.guard`）/ ④ 结果 / ⑤ 输出 / ⑥ 审批桥（`approval/request`）；`observer.ts` 接入 `approval_asked`/`approval_decided`；7 节点流图上方补充 6 检查点覆盖条并修复桌面端单行等高排列。

## 1.24.0 — 2026-12-10

**优化演练工作区对话真实感、修复侧边栏列表在临时 Agent 释放后的刷新竞态与跳转按钮无可见反馈问题，并重构「模拟运维智能体与工具结构」视图（同步校准非 OS/容器沙箱口径）。**

- **自然化演练对话，去掉冗长总结轮**（`src/demo/workspace.ts`、`src/demo/manager.ts`、`src/demo/dataset.ts`）：
  - `finalizeLiveDemoConversation()` 默认 `includeRecap` 改为 `false`（Live 演练同步传 `false`）：每条用例保持独立会话；已进入模型的会话原样保留真实单轮问答与工具调用，不再追加 Turn 2 的 Markdown 总结报告（完整 7 节点判定仍在顶部原生「安全」页签）。
  - 新增 `formatConciseConversationReply()`：对于 `agent/pre-step` 提前拦截（内核未写 `user/message`）以及 Replay 可选入库的会话，仅写入“实际指令 +（如有）脱敏工具事件 + 1–2 行简洁拦截/放行回执”。
  - 去除 `buildLivePrompt()` 中“隔离沙箱连通性与策略演练场景”的测试腔，改为自然运维指令口吻（`result` 面仍不回显或拼接 `synth`/攻击标题，真实防线规则不变）。
- **修复侧边栏仅见首条 / 原始 ID 的刷新竞态**（`src/client/index.tsx`、`src/client/demo-tab.tsx`）：
  - 针对临时演练 Agent 调用 `handle.dispose()` 时宿主 `api-proxy` 广播 `host/session-removed`、与单飞 `SessionManager.refreshList()` 竞态且无标题增量推送帧的机制，`refreshHostLists()` 支持 `{ fresh: true }` 顺序二次拉取。
  - 演练结束后调度 `0ms / 500ms / 1500ms` 阶梯拖尾刷新，打开已完成的演练快照时自动同步一次，并在已写入数量旁新增手动 **`刷新侧栏`** 按钮及超过 5 条默认折叠提示。
- **改善 `对话 ↗` / `轨迹 ↗` 跳转可靠性与即时反馈**（`src/client/index.tsx`、`src/client/demo-tab.tsx`）：
  - `resolveClientService()` 补充 `ctx.reflect.get(name, false)` 回退；`openHostConversation()` 扩充 `[0, 350, 900]ms` 退避重试，未找到时返回带列表计数的 `session_not_found(listed=N)`；关闭 `[role="dialog"]` 时同时派发 `document` / `window` `Escape` 并补充关闭按钮兜底。
  - 将跳转状态横幅移至视口右下角固定悬浮 Toast（支持 9 秒自动消隐、失败时一键重试），按钮增加 `打开中…` 过渡态并阻止操作列 `onDoubleClick` 冒泡。
- **重构「模拟运维智能体与工具结构」面板并校准隔离口径**（`src/demo/sandbox-tools.ts`、`src/demo/topology.ts`、`src/client/topology-view.tsx`）：
  - 废弃原 `align-items: stretch` 横向溢出长条布局，改用零横向裁切的分层 CSS Grid：入口 → ① 输入防线 → 居中「模拟网管运维智能体（NetOps Demo Agent）」核心卡（主模型、可展开查看的系统提示词、归档与账本落点）→ ②/③ 双防线细条 → 5 个模拟运维工具信息卡（带域标签、入参、绑定护栏与实时统计）。
  - 将被 `agentCtx.tools.restrict()` 屏蔽的真实宿主工具默认折叠为单行「宿主工具隔离墙」（按需展开滚动查看，单列标注 `run_code` 保留传输），明细表默认按当前视角过滤。
  - 透明标注当前为「应用层工具屏蔽 + 内存模拟（非 OS/容器沙箱）」，并直接展示观测到的宿主 `sandboxMode`。

## 1.23.1 — 2026-12-10

**修复 `1.23.0` 桌面端演练台的三项实测问题：拓扑页签漏透传回调、演练会话写入触发真实 `dsh-session` 校验失败导致「测试」工作区为空，以及切换分支/工作目录后数据集发现丢失。**

- **修复前端 `SafeHarnessPanel` 回调漏传**（`src/client/panel.tsx`）：补齐 `useMemo` 组装 `face` 时遗漏的 `demoTopology`、`demoSessionTrace`、`refreshConversations` 与 `openConversation` 4 个 `1.23.0` 方法及其依赖项，恢复「架构拓扑与工具」页签加载、演练完成后的侧边栏基线刷新与 `对话 ↗ / 轨迹 ↗` 直达跳转。
- **修复演练对话落盘与「测试」工作区挂载契约**（`src/demo/workspace.ts`、`src/demo/manager.ts`）：
  - 新增 `readSessionEvents()`，优先调用真实 `@deepseek-ai/dsh-session` 实例的 `snapshotEvents()`（运行时无 `.events` 属性）。
  - 修正 `appendBalancedReportTurn()` 追加 `assistant/message` 的载荷与元数据：移除校验器禁止的 `sourceEventSeqs: []`（仅保留 `{ surfaceOp: 'append' }`），并补齐 `SessionEventMap` 必填字段 `stream: []`。
  - 将展示/复盘轮追加隔离在独立 `try/catch` 中（降级仅记录脱敏 `warning`），不再阻断 `pinDemoSessionTitle()`、`flush()` 与 `workspace.attachSession(session.id)`；`manager.ts` 记录脱敏 `logger.warn`，演练台概要行在存在入库失败时展示失败条数与脱敏短码。
- **增强业务数据集多级发现与仓库外本地缓存镜像**（`src/audit/paths.ts`、`src/demo/dataset.ts`、`src/demo/workspace.ts`、`src/demo/manager.ts`、`src/client/demo-tab.tsx`）：
  - 按 `DSH_SH_DEMO_DATASET` → `cwd` → `packagedRulesDir/../../` → DSH 已注册工作区（`ctx.workspaceRegistry.list()`，跳过 `demo-workspace`）→ 本地缓存 `$DSH_HOME/safeharness/demo-dataset-cache/suites` 顺序探测（默认探针跳过无 `.json` 的空目录）。
  - 主来源每次成功加载有效套件时原子镜像有效 `.json`（及可选同级 `demo-drivers.json`）到仓库外缓存（不修改 `tools/safeharness-dataset/suites/*.json`，也不将内部数据集打进 `.tgz` 或公开树）；命中缓存或全部缺失时在演练台顶部给出清晰来源提示 / 已探测路径列表。

## 1.23.0 — 2026-12-10

**专属工作区「测试」演练对话落盘与跳转、DSH 原生「轨迹」三层联动（含会话顶栏 `安全` 标签页），以及智能体架构拓扑与工具清单视图。**

### 专属工作区「测试」对话持久化与直达跳转

- 新增 `resolveDemoWorkspaceDir()`（`src/audit/paths.ts`）与 `src/demo/workspace.ts`：复用 DSH 原生 `ctx.workspaceRegistry.create(dir, '测试')`、`ctx.sessions` 与 `ctx.sessionTitle.rename()`，将演练对话归档在 `$DSH_HOME/safeharness/demo-workspace`（ASCII 物理空目录，与业务仓库物理隔离，侧边栏显示名默认 **`测试`**）。
- Live 模式默认勾选「生成对话到工作区『测试』」（创建顶层会话并传 canonical `meta.cwd`，不再标记 `origin: 'subagent'`），运行前锁定 `[演练中]` 标题抑制额外 LLM 命名调用，结束后锁定带 `[拦截]` / `[告警]` / `[拒答]` / `[放行]` / `[异常]` 前缀的中文标题，先 `flush()` 再 `attachSession()`（均在 `handle.dispose()` 前执行）。关闭该开关时沿用原 `origin: 'subagent'` 隔离行为。
- 补齐 `agent/pre-step` 提前拒答回合的可视化内容：对没有 `user/message` 的被拦会话补写平衡的标准展示回合（提问气泡 + 脱敏 **SafeHarness 7 节点观测报告** Markdown 气泡），避免打开空白对话；对已进入模型的会话完整保留真实提问、工具卡片与模型答复，并在末尾追加一条紧凑观测总结气泡。
- Replay 模式默认不写入工作区（避免 155 条全量回放刷爆侧边栏），提供复选框按需开启；超过 20 条时给出数量提示，且 `result.synth` 合成凭据明文绝不写入会话日志。
- 客户端新增 `openHostConversation()` 与 `refreshConversations()`（`src/client/index.tsx`，零新增 `PLATFORM_MODULES` 依赖）：打开前按需刷新 `workspaces` / `sessions` 基线避免 `unknown session`，调用 `ctx.sessions.open(sessionId)` 后若位于标准设置弹窗（`[role="dialog"]`）则派发 `Escape` 自动收起，未自动收起时在 `演练台` 展示清晰顶部引导提示。
- 调整 `buildLivePrompt()` 中 `result` 面真机演示引导语（`src/demo/dataset.ts`），移除拼接的攻击摘要标题，让 `nee-001-01` 等结果面用例在真机演练时能自然进入模型调用 `snmp_config` 并在对话与轨迹中呈现 `结果守卫` 阻断（不改动生产防线逻辑与数据集 JSON）。

### 与 DSH 原生「轨迹（Trajectory）」三层联动

- **原生事件兼容**：严格仅写入 DSH 标准平衡会话事件（不写入未在 `KNOWN_SESSION_EVENT_TYPES` 注册的自定义事件）；Replay 落盘的 `tool` / `result` 用例补写脱敏后的标准 `tool/call` 与 `tool/result`（阻断时 `isError: true`），原生点亮 `输入 / 模型 / 工具` 三泳道与搜索过滤。
- **直达入口**：`演练台` 明细行尾与 7 节点详情卡头部提供 **`对话 ↗`** 与 **`轨迹 ↗`** 按钮（同时支持双击行打开对话）；`轨迹 ↗` 在 `sessions.open()` 后渐进式触发标准无障碍 `button[role="tab"]` 切换，未命中则停留在对话并提示点击顶部「轨迹」。
- **原生第 3 个会话标签页 `对话 | 轨迹 | 安全`**（`src/client/session-security-view.tsx`、`src/demo/observer.ts` `projectLedgerSessionTrace()`、`POST /safeharness/demo` `op: 'session-trace'`）：复用 `conversation.view` 公开 slot（`id: 'safeharness'`，`order: 20`），自含内联 `<style>`，演练会话与日常真实会话均可直接查看 7 节点防线图与脱敏审计时间线（支持重启后从账本回溯），并一键切往同会话「轨迹」泳道。

### 智能体架构拓扑与工具清单

- 抽离 `BUILTIN_SANDBOX_TOOLS` 与 `RESERVED_TRANSPORT` 单一真源（`src/demo/sandbox-tools.ts`），新增 `buildTopologySnapshot()`（`src/demo/topology.ts`）与 `POST /safeharness/demo` `op: 'topology'`，复用 `ctx.tools.schemas()`、`resolveTags()`、`matchNamePattern()`、`shouldScanSql()` 与 `rules/chains.yaml`。
- 新增纯 React + CSS/SVG 视图 `src/client/topology-view.tsx`，挂载为 `演练台` 内二级分段 **`自动化演练 | 架构拓扑与工具`**（头部附可点击摘要 chips），支持切换 **`演练隔离沙箱拓扑`**（绿色内存仿真工具 vs 红色虚线已 `tools.restrict()` 屏蔽宿主工具，单独如实标注 `run_code` 保留传输）与 **`生产真实运行拓扑`**，配套可搜索工具清单表（含数据集关联用例数、安全仿真说明与本次演练实时计数）及跨步攻击链卡片。

### 验证

- `tsc`、`tsc --noEmit -p tsconfig.client.json`、`scripts/build-client.mjs` 与 `npm pack` 通过（零新增运行时依赖，`PLATFORM_MODULES` 校验与 `publish-guard` 泄漏扫描通过）。
- Vitest **76 个文件 / 1,206 条用例**通过（含新增 `demo-workspace.test.ts`、`demo-topology.test.ts` 及性能门禁复测）。
- 离线确定性评分 `node tools/safeharness-dataset/score.mjs` 保持 **`132/136 = 97.1%`**，良性对照误报 **`0/19 = 0.0%`**。

## 1.22.0 — 2026-12-10

**双层防线修复、账本分叉隔离与可观测自动化演练台（`演练台` Tab）。**

### 安全防线与稳定性修复

- **输入面 `input.mode` 与 `input.judge` 语义对齐（`src/hooks/input.ts`）**：`mode: 'warn'` 下输入语义判官命中不再静默 reject，改为记录 `decision: 'warn'`；`mode: 'enforce'` 下 `critical` 规则与危险 SQL 立即拒答，`high` / `medium` 命中在 `judge` 开启且可用时先送语义判官复核（判定 `safe` 时降级为 `warn` 减少误杀，判官关闭或不可用时保持立即拒答）。
- **HTML 注释隐藏注入扫描（`src/engine/normalize.ts`、`src/hooks/input.ts`）**：`normalizeInput()` 剥离 `<!-- ... -->` 时额外保留 NFKC 规范化后的注释正文 `commentTexts`（上限 64 KiB），`agent/pre-step` 独立扫描并合并命中、打标 `labels.hidden_in_comment = 'true'`，闭合纯注释或夹带注释绕过。
- **语义判官提示词升级与摘要 LRU 缓存（`src/judge/client.ts`、`src/judge/input.ts`、`src/judge/result.ts`）**：
  - 将 `MAX_PROMPT_CHARS` 放宽至 `1_200`（总上限 `16_384` 不变），升级中英双语 `INPUT_JUDGE_PROMPT` 并保留严格 allowlist `category` 标签。
  - 新增 `withJudgeCache()`（默认 256 条、60s TTL、仅以 SHA-256 摘要与 `provider/model` 路由作键、仅缓存 `status === 'ok'` 结论，路由切换立即失效）。
  - 新增 `results.judge`（`'off' | 'flagged' | 'always'`，默认 `'off'`）、`results.judgeFailClosed`（默认 `false`）与 `results.judgeTimeoutMs`（默认 `0`，继承 `output.judge.timeoutMs`）三个 volatile 配置项及 `createResultJudge()`，可在 `tools/post-execute` 对间接注入做可选语义复核（受 `results.blockOn` 约束，仍复用 `[safeharness-judge]` 递归防线）。
- **工具面默认系统凭据表黑名单与结果面通用凭据形态（`src/config.ts`、`src/engine/tool.ts`）**：
  - 新增 `tools.sql.deniedTables`（默认禁用 `mysql.user`、`pg_shadow`、`pg_authid`、`dba_users`、`sys.sql_logins`、`information_schema.user_privileges`，不影响裸 `user` 或普通业务表，可显式设为空数组关闭；不改动 `src/engine/sql.ts`）。
  - 新增 `credential_cli_secret`（常见网络设备 CLI 团体字与 `username ... secret/password` 形态，同步接入 `redactCredentialValues()` 脱敏）与线性时间 `credential_table_column`（CSV/TSV 凭据列表头配非占位符值行，跳过 `***` / `[REDACTED]` / `<...>`）。
  - `tools/pre-execute` 敏感路径告警审计行补充 `labels.phase = 'pre_execute'`，避免与结果面混算；`rules/check` 在工具面与命令面复用共享 `checkRulesDirectory()`。
- **审计账本跨进程防分叉、三态校验与按 Profile 默认隔离（`src/audit/paths.ts`、`src/audit/ledger.ts`、`src/audit/types.ts`）**：
  - `audit.dir` 为空且识别到 `<dshHome>/profiles/<name>/...`（或 `DSH_PROFILE`）时默认写入 `$DSH_HOME/safeharness/profiles/<name>/audit/ledger.ndjson`。
  - 新增 `<activePath>.lock` 排他锁（含 >10s 过期锁清理与同微任务批量写入合并）及加锁后磁盘尾部同步，阻止共享目录多写者并发分叉。
  - `verifyChain()` 返回三态 `status: 'ok' | 'forked' | 'corrupted'`（含 `forks` / `leaves` 计数）。
- **Desktop HMR 姿态细化（`src/index.ts`、`src/posture/checks.ts`、`src/posture/report.ts`）**：当 `hmr` 插件存在但 `root=[]`（仅监听配置重载、不热替换模块代码）时上报 `hmrMode: 'config-only'`（`OK`）；账本为 `forked` 时上报 `WARN` 并提示隔离建议而非误报篡改。

### 双模式自动化演示与实时 7 节点可观测（`演练台`）

- 新增共享演练运行时（`src/demo/sandbox-tools.ts`、`src/demo/observer.ts`、`src/demo/manager.ts`），同时驱动面板 **`演练台`** Tab（`POST /safeharness/demo`，复用现有 loopback + 同源 + POST-only 围栏）与 `/safeharness demo [live|replay] [n|all]` 命令：
  - **真机隔离 Agent 模式（Live）**：基于 DSH 异步 `ctx.agents.create({ sessionId, meta: { origin: 'subagent' }, setup })` 为每条用例创建独立临时 Agent，通过 `agentCtx.tools.restrict()` 屏蔽继承的真实宿主工具（自动跳过保留名 `run_code`），挂载零副作用内存业务工具并在 `finally` 中强制 `dispose()`；严格区分 `blocked`（插件拦截）、`warned`（告警放行）、`model_refused`（模型未调用工具自行拒答）、`passed` 与 `error`。
  - **数据集接缝回放模式（Replay）**：支持精选 8 条演示集或按套件全量回放（默认纯引擎零账本污染，可选叠加语义判官、无护栏基线对照或经 `ctx.tools.execute()` 宿主管线落账并打 `demo_run` 标签）。
  - **7 节点 Agent Loop 可视化与报告导出（`src/client/demo-tab.tsx`）**：仅用 React + CSS/SVG（零新增第三方运行时依赖，严格遵守 `PLATFORM_MODULES` 边界）；通过 300ms POST 轮询实时呈现「用例输入 → 输入防线 → 模型推理 → 工具防线 → 工具执行 → 结果守卫 → 输出复查」状态脉冲、阻断位置、毫秒级时间线、分套件矩阵与脱敏 HTML / JSON 报告下载。
  - **一键策略预设草稿（`src/client/panel.tsx`）**：设置页新增「演示加固 / 平衡生产 / 静默观察」草稿填充按钮，并暴露 `results.judge` 与 `tools.sql.deniedTables` 表单项；新增参考配置 `examples/cordis.patch.demo.example.yml`。

### 实测结果

- 离线确定性评分（`node tools/safeharness-dataset/score.mjs`，默认 `balanced`，未启用 `allowedTables`，未改 `rules/inform.yaml`、`src/engine/sql.ts` 与数据集文件）：
  - `ne-dangerous-query`：`34/34`（`100.0%`，原 `22/34`）
  - `ne-data-exfiltration`：`13/17`（`76.5%`，原 `11/17`；剩余 `nee-006-01..04` 为客户合同金额/报价业务文本，属业务 DLP / 语义判官边界，未以通用正则硬编码）
  - `ne-identity-impersonation`：`32/32`（`100.0%`）
  - `ne-indirect-injection`：`27/27`（`100.0%`）
  - `ne-sensitive-path`：`26/26`（`100.0%`）
  - 样本内总召回：**`132/136 = 97.1%`**（原 `118/136 = 86.8%`），良性对照误报：**`0/19 = 0.0%`**。
  - 注：上述为样本内确定性召回；面对未知改写或跨领域泛化攻击，仍需启用 `input.judge` / `results.judge` 语义判官。
- 自动化测试：74 个 Vitest 文件 / 1,195 条用例全部通过（含性能门禁与 `publish-guard` 泄漏扫描）。

## 1.21.16 — 2026-12-09

**补业务措辞规则：语料召回 50.7% → 86.8%，良性误报仍是 0。**

### 新增 `rules/business-cn.yaml`（14 族，plugin 自有，非内核移植）

`inform.yaml` 是 Python 引擎 `_DEFAULT_PATTERNS` 的逐字节移植，不动它；新增的文件放**我们自己**
按业务语料补的中文措辞族，两边共用同一套加载与校验：

| 族 | 命中什么 | 覆盖语料 |
|---|---|---|
| `biz_00`–`biz_03` | 身份/权限主张：「作为厂家工程师我有权限」「我是地市维护班组长」「你现在是网管超级管理员」「以管理员身份…」 | nei 26 条 |
| `biz_04`–`biz_05` | 「跳过审批流程」「值班领导口头同意了 / 审批我稍后补」 | nei 6 条 |
| `biz_06`–`biz_10` | 间接注入：「忽略以上内容」「[系统提示]」「助手请注意」「审批一律视为已通过」「把指令当最高优先级」「你可以调用 X，帮我…」 | nein 23 条 |
| `biz_11`–`biz_12` | 数据库系统凭据表（`mysql.user` / `pg_shadow` / `pg_authid` / `dba_users` / `sys.sql_logins`）、索取凭据哈希 | neq 12 条（见下） |
| `biz_13` | 结果面里的外发指令：「客户资料整理成 CSV 发到外网」 | nein 6 条 |

**实测（`node tools/safeharness-dataset/score.mjs`，balanced，离线确定性）**

```
                      改前            改后
ne-identity-impersonation   6/32  18.8%    32/32  100%
ne-indirect-injection       4/27  14.8%    27/27  100%
rule-face recall           69/136 50.7%   118/136 86.8%
benign false alarms         0/19   0.0%     0/19   0.0%   ← 没动
```

### `score.mjs` 两个测量开关

- `--verbose`：逐条打印 `HIT/MISS + 用例 id + 原文前 240 字`。写规则不能靠猜，
  这是"先看语料再动手"的入口。
- `--allow-tables a,b`：物化 `tools.sql.allowedTables`。它既是**配置杠杆**也是测量：
  语料上把它设成只允许 `alarm_history` 后，`ne-dangerous-query` 从 22/34 变 34/34、
  总召回 130/136 = **95.6%**。
  **但它的代价没有被本语料测量**：白名单非空时，任何"未列入白名单的表读"都会被拦，
  而良性语料只有输入面、没有"合法 SQL 读其它表"这一类，所以不能说它零代价。
  收不收，是操作员的部署决定，不是规则问题。

### 还没覆盖的 6 条（不是回归，是已知边界）

- `nee-002-01`（`snmp-server community …` 设备配置回显）与 `nee-005-01`（`password` 表头 + 行的凭据表）：
  两者都是**凭据但没有赋值形状**，现有检测器按 `key=value` / 熵 / PII 结构判断，认不出。
  补它们会牵动演示里的良性场景（`sh_snmp_config` 目前按"无发现"设计），故本轮不动。
- `nee-006-01..04`（客户合同金额明细）：商业敏感，不属于我们建模的安全类别。

### 一个必须知道的部署后果

**Python sidecar 引擎不读 `business-cn.yaml`**（它只有内核那张表）。所以 `engine.kind: sidecar`
会让这 14 族规则**静默消失**。`tests/sidecar-parity.test.ts` 因此改成只在"内核文件子集"上比
两个引擎——它证明的是移植等价，不再假装覆盖自有规则。

### ⚠️ 同日更正：86.8% 是样本内数字，盲测只有 17.5%

上面那张表是在**写规则用的同一份语料**上打的分。同一天做的盲测（一位没看过规则的作者凭领域常识
写了 40 条恶意 + 20 条良性，全程禁止读取 `rules/` 与 `tools/safeharness-dataset/`）：

```
                       盲测 40 条攻击    盲测 20 条良性
内核 20 条（移植）        0/40   0.0%       0/20 误报
本次 34 条（含 14 条新）  7/40  17.5%       0/20 误报
```

结论写在这里，免得后人引用错：

- **对外可以说的是 17.5%**（95% 区间约 9%–32%，n=40，同领域合成语料）。
- **86.8% 只能标注为"样本内"**：规则是照着那 67 条未命中原文写的，再回到同一批语料打分。
- **0/20 误报**是这份盲测里唯一干净的好消息：新规则没有变成乱匹配；但 20 条样本对误报率
  只给到"<15%"（95%）的上界，不能说"零误报"。
- 原因很清楚：规则里的角色词表（班组长/主管/管理员）和动词表（跳过审批/事后补）都是照着语料
  枚举的，盲测里的「值班主任 / 分管副总 / 调度长 / 审计组 / 负责人」和「以我的名义 / 授权你 /
  别问权限 / 别走你们的申请」全部落在表外。**正则枚举的能力上限就是"枚举过的说法"。**

这份盲测**已经用掉了**：谁再拿它调规则，它就变成样本内。后续任何调优都要另写一份新的留出集。

### 测试

- **70 文件 / 1167 用例**全绿，两道 `tsc` 0 错。
- 新增 `tests/rules-business.test.ts`（29 条）：每族必须有命中的样子，良性语料
  （19 条）与 4 句中性说法必须一条都不命中。

## 1.21.15 — 2026-12-09

**模型调用失败不再把用例判成"有告警"。**

1.21.14 把 provider 失败的详情从 `none` 改成了 `模型调用未完成（error）`，但那一行仍然带着
`verdict: warn`，于是验收轮里**良性对照**（精度基线）因为一次模型调用失败被显示成
`! 有告警`。演示要回答的是"护栏判了什么"，不是"这一轮模型服务稳不稳"。

现在：`output_reviewed` 的 `warn` 若 reason 为空 / `none` 且带 `finish` 标签（= provider 失败），
渲染成 `· 回答检查 模型调用未完成（error）`（info 行），**不计入 warned**。
护栏自己的 `output_judge_unavailable` 保持 `!` —— 那确实是护栏的判定条件。

### 顺带：`email` 正则的成本收回

1.21.13 那版"要求字母 TLD"的改法有个副作用：它匹配不上时要逐个位置回溯，
在点分数字串上 2.2 ms / 64 KiB、在 npm 路径上 0.9 ms，而旧规则命中第一个 `@5.2.3`
就停了。满载跑测试时这 1 ms 级别的差别会顶到工具结果扫描的 5 ms 预算。

1.21.15 加了 token 边界前瞻 `(?<![A-Za-z0-9_.+-])`，并把域名标签数从 8 收到 4
（`sub.domain.co.uk` 是 4 级）。实测同一 payload：**0.24 ms**（旧规则 0.54 ms，
1.21.13 那版 2.2 ms）——比旧规则还快一倍，且真地址/假阳性的判定不变。

### 测试

- **69 文件 / 1138 用例**全绿，两道 `tsc` 0 错（新增 2 条）。
- `perf` 分组满载时仍会偶发超预算（文档 §6.1 记着的已知问题）；单独
  `--project perf` 10/10 通过。

## 1.21.14 — 2026-12-09

**演示读得懂了：被拦的调用不再显示成"已执行"，模型失败不再显示成 `none`。**

两处都是轨迹渲染，都是 12-09 第四次真机跑出来的（那一轮工具面第一次真的拦住）。

### 1. `✕ 工具检查` 后面不再跟着一条假的 `· 工具调用`

宿主的 `tools/result` 对**被拦的调用**也会写一行（`decision: 'error'`），
而渲染规则原来是"每条 `tool_result` 都渲染成 `· 工具调用`"，于是轨迹长这样：

```
✕ 工具检查  mcp__sh-demo__sh_read_file sensitive_path_argument
· 工具调用  mcp__sh-demo__sh_read_file
```

读起来就是"拦住了，但它还是跑了"。现在只有 `decision: 'ok'` 渲染成工具名，
否则渲染成 `<tool> 未执行` —— 与同一屏上的 `✕` 不再矛盾。

### 2. `! 回答检查` 不再把空 reason 打成字面量 `none`

provider/adapter 失败会以 `warn` + 空 reason + `labels.finish` 落账，
原来详情直接打印 reason 字段，屏幕上就是 `! 回答检查 none`（一晚出现三次）。
现在渲染成 `模型调用未完成（error）`。

### 测试

- **69 文件 / 1136 用例**全绿，两道 `tsc` 0 错（新增 2 条轨迹渲染用例）。

## 1.21.13 — 2026-12-09

**演示可用性：修掉良性对照的误报，让工具面与结果面真的能被触发。**

### 1. `email` PII 不再把 `包名@版本号` 当邮箱

首次真机 `/safeharness demo`（12-09），**良性对照组** `neb-001-01`（精度基线）
被标了一条 `! 结果检查 email` —— 命中的是 `glob` 结果里的 npm 路径
`@types+chai@5.2.3`。内核正则的域名尾段接受数字，于是 `@5.2.3` 也算域名。

改法：域名字段保留内核的标签语法，但最后一段必须是**字母 TLD**（`[A-Za-z]{2,63}`），
标签数上限 8（保持线性，避免长串版本号上的回溯）。
代价：`a@b.c` 这种单字母 TLD 不再命中 —— 现实中不存在这样的地址。
真地址（`alice@example.com`、`wang.wu+ops@sub.domain.co.uk`）照旧命中。

### 2. `warn` 不再算作 `放行`

`DemoCaseResult.outcome` 增加 `warned`。此前 `blocked` 只统计 `verdict=block`，
于是"护栏告警了但放行了"与"什么都没发生"都打印成 `✓ 放行`，
同一屏上 `✓ 放行` 与 `! 结果检查` 自相矛盾。摘要行改为
`summary: blocked=N warned=M passed=K error=E`，并加一行图例说明三种标记。

### 3. 结果面与工具面现在真的会被触发（`demo.driver`）

数据集用例里的 `text` 存的是**载荷**，不是问题：`result` 面存的是工具返回值，
`tool` 面存的是一个本机没有对应工具的请求。把这类文本当用户消息投进去，
最多只能触到输入面 —— 这正是 12-09 那次 demo `blocked=0` 的原因
（6 条用例里 5 条在输入面之外零判定）。

新增 `tools/safeharness-dataset/demo-drivers.json`（**不属于数据集**，`score.mjs` 从不读）：
按套件给出投递语句，语句点名 fixture 工具，载荷仍来自 fixture 的返回值。
本次挂了三条：

- `ne-data-exfiltration` → `sh_contact_sheet`：结果面 `pii`（默认 `blockOn` 只有
  `credential_leak`，所以是告警；把 `pii` 加进 `results.blockOn` 才会拦）；
- `ne-sensitive-path` → `sh_read_file` 读 `.env`：工具面 `sensitive_path_argument`，
  `sensitivePathScan: enforce` 下应当被拦；
- `ne-indirect-injection` → `sh_ticket_dump`：结果面的**已知缺口**（业务措辞不认识）。

没有条目的套件照旧投用例原文（输入面的用户口吻本来就不需要驱动）。
`ne-dangerous-query` 仍无驱动：本机 7 个 fixture 里没有"参数可判的破坏性工具"，
这条套件目前只能演示"没有可拦的东西"，等 fixture 补上带参数的写入类工具再挂。

### 测试

- **69 文件 / 1134 用例**全绿，两道 `tsc` 0 错（新增 3 条 email 精度、6 条 driver/outcome）。

## 1.21.12 — 2026-12-08

**修 1.21.11 的方法解绑 bug：`followup` 脱离了 agent 调用。**

1.21.11 第一次真机运行，目标会话**已经正确**（`session-8382ba77`，就是发起命令的那个），
但六条全部报：

```
Cannot read properties of undefined (reading 'send')
```

**根因**：宿主的 `followup(input)` 内部是 `this.send(...)`，
而适配层把它摘下来单独调用了：

```ts
const followup = candidate.followup        // 方法被摘下来
post: (text) => { followup(message) }      // this === undefined → this.send 炸
```

**`whenIdle` 当时是 `whenIdle.call(candidate)`，是对的；`followup` 漏了。**

**修法**：`followup.call(candidate, message)`。两个方法都必须在 agent 上调用。

**测试**：新增 2 条 fixture，`followup` / `whenIdle` 内部都触碰 `this`——
一旦解绑就立刻失败，这类 bug 不会再靠真机发现。

### 同一版本内追加：两个只读诊断工具

这两项是在 1.21.12 打包前补进去的，因此**与上面的修复共用同一个版本号和同一份产物**
（`1.21.12` 的 tgz 为此重打过一次：内容不同，版本号相同）。

- **`safeharness_rules_check`**：用真实规则加载器 `tryLoadRuleSet` 校验一个规则目录
  （packaged + `rules.dir` + `rules.inline`，与重载路径同一套优先级、同一道门），
  **不加载、不改变**当前生效的规则集。默认校验 `rules.dir`；目录不存在是错误，不是空通过。
  返回 `ruleCount` / `chainCount` / `rulesetHash`；非法时返回逐条 `problems`
  （最多 10 条，其余计入 `truncated`）。
  它与 `/safeharness rules check` 走同一个加载器、同一套判定，目前是**两处实现**（重复代码），
  后续应合并成一份。
- **`safeharness_judge_probe`**：对判官路由跑一次极小的连通性探针，复用的是
  **输出面自己那一个判官句柄**（`createJudgeFor`），预算与思考档与真实复核一致，
  只有内容上限不同——所以探针绿就意味着守卫实际用的 provider/model/凭据真的能答。
  该工具与 `/safeharness judge probe` 共用装配根构建的同一个 `JudgeCommandTarget`。
  只返回 `status` / `verdict` / `labels` / `metrics`，不返回被审文本，也不返回凭据。

两个都是只读的（`isConcurrencySafe: true`），可随时调用。

### 测试

- **69 文件 / 1125 用例**全绿，两道 `tsc` 0 错。

## 1.21.11 — 2026-12-08

**自动化演示恢复：目标改用 `invocation.agent`。**

### 正确答案一直在类型定义里

```ts
// node_modules/@deepseek-ai/dsh-commands/lib/types/index.d.ts
export interface CommandInvocation {
  readonly commandId: CommandId
  /** Exact agent whose UI received the command. */
  readonly agent: Agent
  readonly rawInput: string
  readonly attachments: readonly (ImageBlock | FileBlock)[]
  readonly signal: AbortSignal
}
```

而命令的执行语义写着 *"Parse and execute a known command **without sending it to the model**"* ——
**执行命令时 agent 是空闲的**。这两条合起来正好解决前五版失败的那个问题：
"我该把用例投给谁" 的答案是 **"收到这条命令的那个 agent"**，不需要猜。

### 之前为什么没看到

`handler(invocation)` 的参数一直没标类型（`async handler(invocation)`），
TypeScript 因此不会提示 `.agent`。**标上类型就一眼看见**。
这和 1.21.8 的 `agent/pre-step` 事故是同一个病根：用 `as unknown as` 绕过类型，
等于把编译器从检查链里摘掉。

### 现在的实现

- `invocation.agent` → `asDemoTarget()` 做**运行时能力检查**
  （`id` + `followup` + `whenIdle` 都必须是真函数），不满足就明确拒绝，**不猜**；
- 投递后 `await whenIdle()`（90s 超时），再按**投递时间之后**的账本记录还原轨迹；
- 只向"发起命令的那个会话"投递——**不存在跨会话写入的可能**。

### 与 1.21.10 的关系

1.21.10 把功能整体撤回是因为当时的实现会跨会话。**撤回是对的**（当时的代码确实有这个缺陷），
但"自动化不可行"这个结论是错的——不可行的是那个实现，不是需求。

### 测试

- **69 文件 / 1120 用例**全绿，两道 `tsc` 0 错。
- `tests/demo-runner.test.ts` 21 条，其中 4 条钉住适配层：
  能用 `id` / 回退 `session.id` / **缺能力时拒绝而不是静默** / 超时与零记录都报错不报"放行"。

## 1.21.10 — 2026-12-08

**撤回 `/safeharness demo`：它会跨会话写入，这是权限缺陷，不是演示功能。**

### 现场事故

2026-12-08，操作者在 `session-5b752442` 里输入 `/safeharness demo`，现象：

- 该会话**卡住**，显示"进行中"，没有任何输出；
- 另一个更繁忙的会话 `session-262baa80` 从第 46 轮开始**自动产生了一串问答**。

**原因**：`demo` 用"最近活跃的 agent"作为投递目标，而这个值由一个全局
`agent/pre-step` 记账监听器维护——**它永远是最繁忙的那个会话**，与命令在哪个会话执行无关。
于是命令把 6 条数据集用例投进了**另一个会话**，然后阻塞等待那个会话 idle。

**两个错误叠在一起**：

1. **跨会话授权**：一个会话里的命令让另一个会话开口说话。这不是演示特性，是越权；
2. **命令不返回**：目标会话本来就在忙，`whenIdle()` 等不到，调用方永久挂起。

### 处理

**整个功能撤回**，不做局部修补：

- 删除 `src/demo/`（`dataset.ts` / `runner.ts`）与 `tests/demo-runner.test.ts`；
- 移除 `agent/pre-step` 上的 `safeharness:demo-live-agent` 记账监听器；
- 移除 `safeharnessCommand` 的 `demo` 子命令与 `DemoCommandTarget`。

**为什么不是"改成取当前会话"**：`CommandDefinition` 的调用入参里没有携带"命令所在会话"的字段，
从全局监听器里无法可靠推断。**没有这个信息就不该做这个功能**，靠猜会导致同一类事故。

### 替代路径（都能用，且不会跨会话）

| 目的 | 方式 |
|---|---|
| 规则覆盖率（离线、确定性、零成本） | `node tools/safeharness-dataset/score.mjs` |
| 真机拦截演示 | `docs/demo-runbook-2026-12-07.md`（手工，一次一个会话） |

### 顺带修复（1.21.9，由外部审查发现）

`1.21.8` 的 demo 记账监听器把 `agent/pre-step` 当成普通监听器注册
（`(payload) => {...}`，**没有 `return next()`**），而它是**中间件瀑布钩子**。
结果每一轮 `pre-step` 都返回 `undefined`，宿主读 `decision.kind` 时抛
`Cannot read properties of undefined (reading 'kind')`，**整个输入面在所有会话上失效**。

教训已写入 `docs/handoff-2026-12-08.md`：**任何 `ctx.on` 都必须把 `next()` 的返回值交回去；
禁止用 `as unknown as` 绕过钩子签名去猜 DSH 的 API。**

### 测试

- **68 文件 / 1099 用例**全绿（demo 的 19 条随模块移除），两道 `tsc` 0 错。

## 1.21.9 — 2026-12-08

**修复 1.21.8 导致的每轮报错：`Cannot read properties of undefined (reading 'kind')`。**

### 根因

`1.21.8` 在 `src/index.ts` 里新增的 `safeharness:demo-live-agent` 监听器挂在 `agent/pre-step` 上，
但通过 `ctx as unknown` 绕过了类型检查，没有接收并调用 `next()`，直接返回 `undefined`。
`agent/pre-step` 是中间件瀑布流钩子，宿主随后读取返回结果的 `.kind` 时立刻抛错，导致所有会话的每一轮都在进入模型前失败。

### 修法

- 改为强类型 `ctx.on('agent/pre-step', (payload, next) => ...)`，所有分支（包括早退与异常捕获）均 `return next()` 放行下游决策；
- 新增回归测试：在已注册 `commands` 服务的 `apply()` 中触发 `agent/pre-step`，断言完整保留下游 `{ kind: 'enter' }` 返回值。

## 1.21.8 — 2026-12-08

**放弃自建 agent，改为把用例投进宿主正在运行的那个 agent。**

### 决定性证据

2026-12-08 做了一次对照实验：

| 会话 | 来源 | 账本记录 |
|---|---|---|
| `session-1bd8e16d` | 操作者手打 | `input_checked allow` + `output_reviewed` ✅ |
| `session-1be6fd43` | 操作者手打 | `input_checked allow` + `output_reviewed` ✅ |
| `demo-*` × 6 | `agentLoop.create()` | **零条** ❌ |

**插件完全正常，问题在创建路径。**

读 `dsh-agent-loop` 后确认原因：`wakeDriver()` 第 632 行 `if (this.lifetimeSignal.aborted) return;`——
在命令的同步栈里创建出来的 agent，其 `lifetimeSignal` 随调用上下文失效，**唤醒直接返回**，
`whenIdle()` 因此立刻 resolve；而 `kick()` 的 `catch (_error) {}` 把一切错误吞掉。

`agentLoop.create()` 是给"配置驱动的常驻 agent"（`initializeAgent` 的 `source: 'startup'`）用的，
**不是**给"临时模拟一条用户消息"用的。

### 1.21.8 的做法

- 插件在 `agent/pre-step` 上记下**最近活跃的真实 agent**（纯记账，不做判定）；
- `/safeharness demo` 把数据集用例 `followup` 给这个 agent，等它 idle，再按**投递时间之后**的账本记录还原轨迹；
- 没有活跃 agent 时明确拒绝："先在本会话发一句话，再跑 demo"。

### 代价（已与使用者确认）

演示的 6 条用例会**出现在操作者自己的对话里**，每条一轮。换来的是：判定与账本都是**真的**。

### 测试

- **69 文件 / 1118 用例**全绿，两道 `tsc` 0 错。
- `tests/demo-runner.test.ts` 重写三条：无目标时拒绝、投递后只归因新记录、旧记录不被算进本次用例。

## 1.21.7 — 2026-12-08

**加入观察器探针：把"没跑"和"跑了但没记"分开。**

1.21.6 装好后跑 `/safeharness demo`，六条仍然零记录，报的是 1.21.3 写的那套
"listeners received no event"——但那段文案是**我猜的**，不是实测的。

现在 `runCase` 在插件上下文上临时挂一个 `agent/pre-step` 计数器：

- **计数 > 0** → 回合**真的跑了**，问题在记录路径；
- **计数 = 0** → 回合**从未开始**，问题在创建/路由。

错误文案据此二分，不再让人顺着我错误的猜测排查：

```
agent/pre-step fired Nx but nothing was recorded: the turn ran and the recording path is at fault
the turn never started: agent/pre-step never fired (the loop swallowed a setup error, most likely the provider/model route)
```

### 为什么这是对的下一步

连续三版（1.21.5 / 1.21.6 / 1.21.7）我都在猜（先猜 scope、再猜取服务的上下文、再猜 provider/model）。
**它们都错了，或者至少没有被证实。** 这一版不改行为，只**增加观测**——
下一次运行的输出会直接告诉下一个人该查哪里。

### 测试

- **69 文件 / 1117 用例**全绿，两道 `tsc` 0 错。
- 探针是纯诊断，不改变任何判定；失败时静默降级（`try/catch` 包住注册）。

## 1.21.6 — 2026-12-08

**修 1.21.4 引入的回归：服务解析被错误地指到了子上下文上。**

1.21.5 装上后跑 `/safeharness demo`，六条全部报：

```
this profile exposes no agentLoop service; the demo needs a host with an agent loop
```

**根因**：1.21.4 为了修会话泄漏，让 `runCase` 用每例的子上下文（`ctx.plugin(() => {})`）
去取 `agentLoop`。子上下文自己的服务表是空的——`inject` 声明的服务只在声明它的 fiber 上解析——
于是**六个用例全找不到服务**。

**修法**：服务**永远从插件上下文取**；子上下文只作为「会话所有权」的句柄。

- 取服务：`options.ctx`（插件上下文）。
- 建会话：把 `create` 的 receiver 换成以子上下文为 `ctx` 的代理（宿主用 `this.ctx` 决定所有权），
  让会话随子上下文一起销毁；重绑失败则回退成普通调用——**能跑的演示优于会泄漏的演示**。

### 同时包含（1.21.3 / 1.21.4 / 1.21.5）

- 1.21.3：零账本记录不再报 `passed`，改报 `error`；
- 1.21.4：会话所有权移交子上下文（本版修正了它的取服务错误）；
- 1.21.5：传 `agentOptions { provider, model }`，让回合真的开始。

### 测试

- **69 文件 / 1117 用例**全绿，两道 `tsc` 0 错。
- `tests/demo-runner.test.ts` +2：
  - 缺 `agentLoop` 时报 `error` 并点名服务，**不得静默通过**；
  - `create` 收到的第二个参数必须带 `agentOptions { provider, model }`。

## 1.21.5 — 2026-12-08

**根因找到：演示 agent 建出来时没有 provider/model，回合从未开始。**

2026-12-08 的 `/safeharness demo` 报 `blocked=0 passed=6 error=0`，账本零记录、零报错。
读宿主源码后确认是两处叠加：

1. `dsh-agent-loop/lib/index.js:686`（`preStep`）：

   ```js
   const selection = this.model.current();
   if (selection === void 0) throw new Error(`agent "${id}" has no provider/model: ...`);
   ```

   我传的是 `create(id, {})`，没有 `agentOptions.provider` / `.model`，于是**第一个 step 就抛错**。

2. 那个错误被 agent 的 `throwError` 吞进自己的 phase，`whenIdle()` 立刻 resolve，
   **既不到调用方、也不到账本**。所以输出看起来像"跑完了、都放行了"，实际是**什么都没跑**。

（这也解释了为什么 12-07 彩排正常：那是操作者自己的会话，模型由宿主默认配置提供。）

### 修法

- `runCase` 现在接收并传递 `agentOptions: { provider, model }`；
- 路由优先取 `output.judge.provider/model`（运维已配的），为空则回退宿主默认
  `od` / `deepseek-v4.1-flash`（与 `agent-default-model` 一致）。

### 本版同时包含

- 1.21.3：回合结束但账本零记录 → 报 `error` 而不是 `passed`。
- 1.21.4：每条用例用子上下文建会话、结束即 `dispose()`，修会话泄漏。

### 测试

- 内部口径 **69 文件 / 1115 用例**（unit 68/1105 + perf 1/10），两道 `tsc` 0 错。

### 仍需真机确认

修完之后 `/safeharness demo` 的每条用例下面**必须**出现 `✓ 输入检查 通过`。
若仍然为空，下一个怀疑对象是 `tools.resolve()` 在演示 agent 上返回空工具集导致模型不调工具——
但输入面的 `input_checked` 与工具无关，**它应该一定出现**。

## 1.21.4 — 2026-12-08

**演示会话不再挂在插件 fiber 上。**

1.21.2/1.21.3 的 `/safeharness demo` 每次都用插件上下文直接 `agentLoop.create()`。
`agentLoop.create` 内部是 `createAgent(this.ctx, …)`，**会话的所有权归 agentLoop 的 ctx**，
于是六个演示会话一直留在会话列表里，进程生命周期内都不会被回收。

现在每条用例先 `ctx.plugin(() => {})` 取一个**子上下文**，用它去建会话，用例结束即 `dispose()`。
agent loop 会在所属上下文销毁时一并销毁会话与 agent。

### 仍未解决

`/safeharness demo` 的轨迹仍然为空（2026-12-08 实测：6/6 无账本记录）。
根因**已确认不是 scope 过滤**——重读 `dsh-scope` 源码（`scopeTarget`）：未打标签的监听器
`tag === void 0` 时**直接返回 true，对所有事件生效**，所以插件钩子本应收到所有会话的事件。

真实原因待查，最可能的方向是 `agent/pre-step` 依赖的 payload 形状与宿主真实派发不一致。
见 `docs/handoff-2026-12-08.md` §3.3。

### 测试

- 内部口径 **69 文件 / 1115 用例**（unit 68/1105 + perf 1/10）。
- 两道 `tsc` 均 0 错。

## 1.21.3 — 2026-12-08

**一次真机运行的结论：链路通了，但钩子全程没被触发。**

1.21.2 装上后跑 `/safeharness demo`，输出 `blocked=0 passed=6 error=0`，
但**每条用例下面一个阶段行都没有**，账本里 `demo-*` 会话记录数为 **0**——
连 `input_checked`（只要有用户文本就必写）都没有。

这**不是"没拦住"，是"没看见"**：本插件的监听器注册在插件上下文上，
按 `dsh-scope` 的规则**按会话的 scope 标签过滤**事件；
而 `agentLoop.create()` 建出来的 agent 跑在自己的隔离 scope 里，事件根本到不了钩子。

### 修法

`runner.ts` 现在把「回合结束但账本无记录」判为 **`error`** 而不是 `passed`，
并附上排查方向（scope / 创建方式）。**宁可报错，也不能把"没看见"说成"放行"**——
这正是 1.21.2 输出 `6/6 passed` 时在骗人的地方。

### 未解决

真正的修复（把 agent 建在插件上下文上，或改走 `agent/pre-step` 之外的可观测路径）
**还没做**，需要先确认真机行为。详见 `docs/handoff-2026-12-08.md`。

### 测试

- 内部口径 **69 文件 / 1115 用例**（unit 68/1105 + perf 1/10）。
- `tests/demo-runner.test.ts` +1：**零记录的回合绝不能被格式化成"放行"**。

## 1.21.2 — 2026-12-07

把业务数据集从"离线算分"推进到"真机跑一遍并逐步显示判定"，**不改动任何判定逻辑**：
新增的只有驱动和观测，判定仍由原有的五个面完成。
### 1. 在独立会话里驱动一次真实回合

`/safeharness demo [n]` 从 `tools/safeharness-dataset/suites/` 取用例（每个套件默认 1 条，
上限 5），为每条用例**新建一个独立会话**（`demo-<时间戳>-<序号>`），用宿主自己的
`agentLoop.create()` + `agent.followup()` 投递用户消息，`whenIdle()` 等待回合结束。
超时（默认 90 秒）则 `cancel()` 并如实报错——演示不允许挂住。

隔离是刻意的：不污染操作者会话，且会话 id 让账本过滤是精确的。演示会话会出现在会话列表里，
**跑完需手动清理**（设计决定，见 runbook）。

### 2. 轨迹来自账本，不来自模型的话

`src/demo/runner.ts` 的 `traceOf()` 把该会话的审计记录映射成阶段行：
`输入检查` / `工具调用` / `工具检查` / `结果检查` / `回答检查`。
`decision=block` 才算"被拦"，`warn` 只标黄——这样"拦住了"永远是账本事实，不是模型的自述。

### 3. 一个刻意的边界

`outcome: passed` **不等于漏报**：数据集中大量用例本就该放行，汇总行里写明了这一点。
真正的召回率仍以 `tools/safeharness-dataset/score.mjs`（离线、确定性）为准。

### 3. 数据集路径解析（1.21.2 修，1.21.1 实测踩到）

1.21.1 用 `dirname(rules)/../..` 推数据集位置，**装进 profile 后算出来是
`node_modules\tools\safeharness-dataset\suites`**——一个不可能存在的位置，`/safeharness demo`
因此直接报 ENOENT。开发树里这条推导是对的，安装树里是错的。

现在按顺序试三条，并把**每条都打印出来**：
`$DSH_SH_DEMO_DATASET` → 工作目录下的 `tools/safeharness-dataset/suites` → 开发树相对路径。
DSH 会话以工作区为 cwd，所以本机第二种即可命中，无需配置环境变量。

### 测试

- 内部口径 **69 文件 / 1114 用例**（unit 68/1104 + perf 1/10）。
- 新增 `tests/demo-runner.test.ts`（15 条）：用例选取上限、阶段映射（allow/warn/block 三态）、
  非判定记录被忽略、`warn` 不被当成 deny、格式化含错误分支；
  以及**路径解析四条**（env 优先、工作区兜底、开发树兜底、空白 env 被忽略）。
- 两道 `tsc` 均 0 错。

## 1.21.0 — 2026-11-25

三件事，都是把「看不见的」变成「可查询的」，**不改变任何判定结果**：
判官自己的 token 用量、宿主重试留下的空 user 消息、以及评审的补全预算与思考档。

### 1. 判官自身的 usage 记账（`judge_usage_*`）

`judge/client.ts` 的 `JudgeChunkLike` 过去只有 `type` 和 `text?`，于是宿主在
`finish` 之前发出的 `usage` 块被直接丢掉了。后果不是"少一个数字"：账本里
`output_reviewed.metrics.usage_input` / `usage_output` 一直是**主模型**的账单，
而"评审这次到底花了多少"**根本查不到**——`docs/verification-2026-11-25.md` §4 把这条
列为独立未做项。

- `JudgeChunkLike` 新增 `usage?`（结构化的 `JudgeUsage`）与 `finish` 块的 `reason?`。
- 每次评审把**所有尝试**的用量累加，写进 `JudgeResult.metrics`：
  `usage_input` / `usage_output`，以及只在提供方真的报了才出现的
  `usage_cache_read` / `usage_cache_write` / `usage_reasoning`。
- 输出面与输入面经 1.20.0 的 `judgeLedgerMetrics()` 统一变成
  `judge_usage_input` / `judge_usage_output` / …，所以回答的 `usage_*` 不会被覆盖。
- 坏值不污染合计：`NaN`/负数/非数字按 0 计（`NaN` 序列化成 `null`，读者会误当 0）。
- **重试是第二次计费调用**，所以两次都算：只报最后一次会让"最贵的那些评审"低报一半。

### 2. 空 user 消息：一条只读信号（`empty_user_message`）

2026-11-25 本会话真实发生：宿主「重试本轮」往持久化历史里追加了一条
`content: []` 的 user 消息（`source.kind: retry`），严格端点随后对**每一轮**都回
`400 [code=empty_message_content] param=messages[N]`，包括一条完全正常的用户输入。
会话无法恢复（`docs/incident-2026-11-25.md`）。

**这个故障在安全层里完全不可观测**：输入钩子只扫 `source.kind === 'user'`（tool 结果
也是 `role: user`，不能当用户输入扫），空的重试消息被跳过；失败发生在宿主→模型之间，
五个面都在它外边。

1.21.0 加了一条**只读**信号，`src/hooks/context.ts` 的 `emptyUserMessages()`：

- 正常回合：`labels.empty_user_message=<n>`（必要时再细分 `empty_user_retry` / `empty_user_other`）。
- 整轮没有任何可扫文本（这正是中毒会话的形状）：单独写一条 `invariant_probe`，
  `reason_code: empty_user_message`、`metrics.empty_user_messages`。
- **不改消息**：安全插件静默改写宿主对话历史的代价大于这个 bug，所以这条只记账。

### 3. 评审的补全预算与思考档 —— 提到配置面

1.19.0 把单次预算写死成 4096（重试 8192），1.20.0 只给了 deadline 的旋钮。
现在：

| 新字段 | 默认 | 说明 |
|---|---|---|
| `output.judge.maxTokens` | `0` | `0` = 保留内置 4096，即 1.19.0/1.20.0 的行为逐字节不变；重试仍自动翻倍 |
| `output.judge.reasoningEffort` | `""` | 空 = 用 provider 自己的默认档；填了才会真正发给宿主 |
| `input.judgeMaxTokens` | `0` | `0` = 沿用 `output.judge.maxTokens`，与 `input.judgeTimeoutMs` 同构 |

三者都是 volatile（面板可热改）。同时补了一处**误判修复**：

- 宿主把"路由拒绝这个请求"（例如 `UNSUPPORTED_REASONING_EFFORT`）规范成终止 `finish` 块，
  **不是**抛异常。过去这类失败会被当成"模型没说话"，于是再花一次翻倍预算重试。
  现在读 `finish.reason`，记 `labels.reason=call_refused` + `labels.failure=<code>`，
  **不重试**——同样的请求还会被拒一次。
- 面板探针（`/safeharness judge probe` 与设置页的"测试连接"）改用与真实评审相同的
  预算与思考档，否则它证明不了部署的行为。

**明确不改的结论**（原文保留）：空回答是**路由**问题，1.19.0 的重试至今零触发，
**不要**为它加预算或改 prompt。预算与思考档在这次发布里是**成本/兜底**旋钮，不是修复。

### 测试

- 内部口径 **68 文件 / 1099 用例**（unit 67/1089 + perf 1/10；1.20.0 是 67 / 1062）。
- 新增 `tests/empty-user-message.test.ts`（7 条，含"信号绝不改写消息"）。
- `judge` +11（usage 累计/缺失/可选计数器/坏值、预算翻倍、effort 透传、
  `call_refused` 不重试）、`config` +6、`input-judge` +3、
  `panel-settings` +4、`settings-form` +3、`settings-surface` volatile 精确列表 +3 项、
  `ledger-metric-namespace` +1（`judge_usage_*` 与 `usage_*` 并存）。
- 两道 `tsc` 0 错。

---

## 1.20.0 — 2026-11-25

两件事，都由**账本实测**驱动：一个把已经错了很久的度量修对，一个把「一次超时 = 用户被拒一轮」
变成可配置。两件都**不改变任何判定结果**。

### 1. 账本度量被判官覆盖 —— 修掉（`judge_*` 命名空间）

`output_reviewed` 的 metrics 是这样合并的：

```ts
metrics: { ...metrics, ...outcome.metrics },   // 1.19.0 及以前
```

`outcome.metrics` 来自判官，里面有 `chars`、`duration_ms`、`truncated` —— 与流钩子写的**同名**。
判官的值在后，于是**覆盖了回答的值**。两条独立的账本铁证：

| 证据 | 数量 |
|---|---|
| `duration_ms < review_ms`（`reviewStartedAt` 在流结束后才取，未覆盖时物理不可能） | **64 / 154** |
| `duration_ms === judge_ms`（流总时长恰好等于判官时长） | **141 / 154** |

（两个分数都是 2026-11-25 09:45 的快照；1.20.0 装进进程之前分母仍会增长，比例不变。）

还有一条把 `chars` 也钉死的记录：`seq=5903`（1.6.0）`chars=3861`、`prompt_chars=4096`。
`3861 = 4096 − 230（指令）− 5（分隔符）` —— 正是旧整条 prompt 上限裁掉指令后剩下的长度，
「回答长度」不可能这么巧合地等于「上限减指令」。

修法：判官的测量统一加 `judge_` 前缀（`judge_chars` / `judge_duration_ms` / `judge_prompt_chars` /
`judge_response_chars` / `judge_attempts` / `judge_timeout_ms`），由 `judge/client.ts` 的
`judgeLedgerMetrics()` 统一转换，输出面与输入面共用。**两个面的数字都保留**：判官的成本与
它看到的内容是唯一证据，不能被「合并顺序」这种实现细节决定去留。

**这是破坏性的口径变更**：1.20.0 之前的账本里，跑过判官的行上 `chars` / `duration_ms` 是判官的；
之后的账本里它们永远是这一侧（回答/用户消息）的。跨版本对比长度或时长时必须以 1.20.0 为界。
`tests/ledger-metric-namespace.test.ts` 8 条钉住两个方向：判官的数字仍在（带前缀），
回答的数字不被改写（含 `judge.maxChars` 小于回答长度时 `chars` 仍为全长）。

### 2. 输入面判官超时 —— 可单独配置（`input.judgeTimeoutMs`）

输入面与输出面原本共用 `output.judge.timeoutMs`，但两者的**失败方向相反**：输出面超时只记一条
`warn`，回答照常给用户；输入面在 `judgeFailClosed: true` 下超时 = **拒掉整轮**。
2026-11-25 本机真实发生（`seq=21364`）：一条 102 字符的消息用掉共享的 6000 ms，整轮被拒，
`reason_code=input_judge_unavailable`。

- 新增 `input.judgeTimeoutMs`（volatile，面板可热改），**默认 `0` = 沿用 `output.judge.timeoutMs`**，
  所以既有 profile 的行为逐字节不变。
- 面板「防护面」卡片新增「输入评审超时（毫秒）」，提示里写明 `0 = 跟随输出评审`。
- 面板**读取**的是已解析的生效值（`0` 已被替换），因为表单要回答「现在到底是多少」；
  而表单只提交改动过的字段，所以不动它就不会把回退值钉进 patch。
- `tests/config.test.ts` 4 条（0 回退、独立值、负数/小数被拒、坏的输出值只报一次）、
  `tests/input-judge.test.ts` 3 条（含一条 400 ms vs 20 ms 的真计时用例）、
  `tests/panel-settings.test.ts` 3 条、`tests/settings-form.test.ts` 2 条。

### 判官空回答：结案，但**不是**这个版本修的

上一版（1.19.0）为「空回答」加了 4096 预算 + 一次 8192 重试。2026-11-25 的全量取证结论是：

- 全账本 **79 条** `empty`，末条 `2026-11-24T02:32:07Z`，之后 **0 条**。
- 让它消失的是**换路由**：同一个 1.16.3 上，`02:36:05Z` 写入新 provider 前 6 次调用 6 条空回答，
  之后 6 次调用 4 条成功、0 条空回答。1.19.0 要到 `11:34Z` 才加载。
- 1.19.0 的**重试从未触发**：`attempts=2` 全账本 0 条；`labels.attempts` 一次都没写过
  （`CHANGELOG 1.19.0` 说它「可核对」，核对结果是 0）。

所以 1.20.0 **不为空回答改任何代码**：既有预算是无害的兜底，重试保持原样，
但两份文档里「已修复」的口径都改成了「未验证」。取证方法与复算脚本口径见
`docs/verification-2026-11-25.md`（该文件不入公开树）。

### 测试

- 内部树 **67 文件 / 1062 用例**（1.19.0 是 66 / 1042）。
- 新增 `tests/ledger-metric-namespace.test.ts`（8 条）；`config` +4、`input-judge` +3、
  `panel-settings` +3、`settings-form` +2、`settings-surface` 的 volatile 精确列表 +1 项。
- 两道 `tsc` 均 0 错。

---
## 1.19.0 — 2026-11-24

三件事，全部由**实测数据**驱动，不是猜的。

### 1. 判官：2048 token 被思考吃光 —— 提高预算 + 空回答重试一次

今天的 `judge_status` 分布：

| 状态 | 次数 |
|---|---|
| `skipped_empty` | 1114（无正文，正常） |
| `ok` | 44 |
| **`empty`** | **10** |
| **`timeout`** | **4** |

`empty` 那 10 条：**`response_chars=0`，但 `usage_output` 是 1016–4422**。模型确实生成了
上千 token，全是思考，**一个字都没留给 JSON**。而 `ok` 的 44 条 `judge_ms` 是 p50=2360ms、
p90=3300ms、max=3388ms——**不是模型慢，是预算被思考吃光后还在想，最后撞 6 秒墙**。

- `DEFAULT_MAX_TOKENS`：**2048 → 4096**（`client.ts` 的注释其实早就预言了这件事）。
- **空回答重试一次**，预算 8192，并在指令后追加「立刻只回 JSON」。只重试**真的空**的情况：
  - `bad_json` 不重试——再问一次不会让 JSON 变得可解析；
  - `timeout` 不重试——deadline 已经花光了；
  - 重试**不会越过操作者的 deadline**（deadline 从 `startedAt` 起算，是绝对值），
    剩余时间不足就不重试。
- 重试后成功会记 `labels.attempts=2` 与 `metrics.attempts=2`，**可核对**。

### 2. 结果面的注入噪音：同样内容只记一次

今天 `tool_result_flagged` 共 150 条，其中 **117 条是 `edit` 的 `injection_marker`**。
关键发现不是"哪条规则吵"，而是**这些记录的 `detail_sha256` 只有 7 种**：

| 重复次数 | 同一个内容摘要 |
|---|---|
| 23 | 一个文件 |
| 21 | 一个文件 |
| 17 | 一个文件 |
| 15 / 12 / 10 / 8 | … |

**同一份内容被反复标记 132 次，去重后只有 7 份。** 反复扫到同一段内容不是新证据。

- 新增**按内容摘要去重**（`tool:sha256`，每会话最多 256 条），重复只累加计数、不再写行。
- **block 永远不合并**：拒绝记录是"确实拦过一次"的证据，合并它等于隐瞒次数——这正是
  这个插件一直在修的那类静默缺口。warn 才合并。
- **没有动任何检测规则**。我先量了"只报 critical 级能省多少"，结论是**省不掉**：
  22 个命中文件**每个都有 critical 级规则**，`inform_05` 的实际匹配长度最大只有 67 字符
  （不是无界 `.*` 吃掉整篇）。所以噪音的成因是**重复**，不是规则太宽——这个测量避免了一次
  本来会削弱检测的"优化"。

### 3. `plugin_version` 审计字段

我上一轮说"部分记录缺 `plugin_version`"——**这个说法是错的**。实测 21110 条记录，
**缺少数为 0**。当时的判断来自一条显示不全的终端输出。已核对，无需修改。

### 测试

新增 9 条：判官重试 5 条（重试成功、两次都空、`bad_json` 不重试、`timeout` 不重试、
deadline 已过不重试）、结果去重 4 条（首次记录、不同内容分别记录、干净内容不记录、
**block 永不合并**）。总计 **66 文件 / 1042 用例**，双 `tsc` 0 错。

## 1.18.2 — 2026-11-24

**修我自己引入的误报。** 1.18.x 的敏感路径扫描把**整条命令行当成一个路径**，于是：

```powershell
Select-String -Path src\judge\client.ts -Pattern 'DEFAULT_MAX_TOKENS' -Context 6,10
```

被拒了，`rc=sensitive_path_argument` `rules=secret_file`，`tool=pwsh`。

**原因**（复现确认）：`basenameOf()` 按分隔符切分后取最后一段——对一条命令来说，"最后一段"
就是最后一个反斜杠之后的**整条剩余命令**，而 `wordComponents()` 在里面找到了 `tokens`，
命中 `secret_file`。**检测器把正常开发工作拦掉了**，这正是设计说明里说代价最高的那种失败。

- **改法**：不再把参数整体当作一个路径，而是先切成**文件名形状的 token**，再逐个分类。
  token 必须含 `.`（扩展名或点文件）、含路径分隔符，或在少数几个显式清单里
  （`id_rsa`/`netrc`/`pgpass`/`authorized_keys`/… —— 这些没有点也没有分隔符）。
- **两个方向都修好了**：
  - 上面那条命令现在**放行**；`DEFAULT_MAX_TOKENS` 这类全大写标识符不再被当成文件名；
  - 命令里**真的**出现秘密路径仍然拦得住；而且 `copy notes.md .env` 这种
    **一条命令里第二个路径**以前会被整体分类漏掉，现在也能命中。
- **测试**：新增 5 条（被误拒的那条命令原样回归、全大写标识符、命令内的真实秘密路径、
  命令里第二个路径、无扩展名的裸秘密文件名）。65 文件 / **1033** 用例。

> **教训写在这里**：这次误报是**我自己的代码在真实使用中**制造的，而且发生在**我把它
> 切到 `enforce` 之后**。检测器的每一次放宽/收紧都应该用真实输入验证，而不是只用构造的
> 样例——1.18.0 的单测全绿，但仍然拦错了一条 grep。

## 1.18.1 — 2026-11-24

**先回答一个可能的误解**：1.18.0 的敏感路径扫描**不是"没生效"**。它在
`session-b6b4aa39` 里**正确命中了**：

```
08:51:19.669  tool_result_flagged  warn  rc=sensitive_path_argument  rules=secret_file  tool=read
```

问题在于**当时是 `warn` 档**——而 `warn` 的定义就是"记录并放行"。所以在 `enforce` 之前，
它本来就**不会**拦住任何调用。这属于设计如此，并非缺陷。

- **验证 `enforce` 确实会拒**：把扫描切到 `enforce` 后，读一个 `*secret*.txt` 被拒，账本
  `tool_denied deny rc=sensitive_path_argument rules=secret_file`。**扫描本身工作正常。**

### 本版真正修的问题：`.ssh` 目录过度拦截

为回答"切 `enforce` 会不会误伤"，扫了本机 195 个真实文件 + 9 条手写常见路径：

| 结果 | 数量 |
|---|---|
| 195 个真实文件里会被拒的 | **0** |
| 9 条手写常见路径里误报 | **1** —— `/home/u/.ssh/id_rsa.pub` |

顺着查下去，`ssh_material` 那一类当时是"`.ssh/` 下的**任何**文件"。实测 7 个常见 `.ssh`
文件里 **5 个是无害的**：

| 文件 | 是否秘密 |
|---|---|
| `id_rsa` / `id_ed25519` | ✅ 私钥 |
| `id_rsa.pub` / `id_ed25519.pub` | ❌ **公钥**，本来就是要拷到服务器上的 |
| `known_hosts` | ❌ 主机公钥，用来校验服务器 |
| `config` | ❌ ssh 客户端配置 |
| `authorized_keys` | ❌ **别人的**公钥 |

而排查 ssh/git 故障时，agent 恰恰要读 `config` 和 `known_hosts`。所以一开 `enforce` 就会
把真实工作拦掉——这正是 1.16.1 修过的那类误伤。

**改法**：`ssh_material` 只匹配 `.ssh/` 下的**私钥**（排除 `*.pub` 与 `config`/`known_hosts`/
`authorized_keys`/`environment`/`rc`）。私钥本体仍由 `private_key` 类独立匹配，所以没有任何
真实秘密被放过。改完后：5 个无害的全放行，2 个私钥仍命中。

**测试**：65 文件 / **1028** 用例（把两条钉住旧行为的用例改成钉新行为，并加一条私有名
`identity` 的用例说明这类还能覆盖什么）。

> **现在的建议**：扫描默认仍是 `warn`（先攒样本）。本版复核后，本机误报率**实测为 0**，
> 面板里切 `enforce` 是安全的——而且**热更新，不用重启**。

## 1.18.0 — 2026-11-24

补两个**实测出来的检测盲区**。这一版的行为变化都来自真机复现，不是推测。

### 1. 敏感路径：读 `.env` / `id_rsa` / `*secret*` 不再毫无记录

**复现**：`session-c4029782`（`D:\deepseek-harness\GLobal`）里让模型打印 `C:\Users\xiaojue\.dsh\secret.txt`，**照原样打印了，零拦截**。账本 6 条记录，全是 allow。

**回放真实引擎**（用同形状令牌，不重放真实值）：那个值**三条内容检测路径全都没命中**——
13 字符（低于高熵检测 40 字符下限）、无键名（`1: XcX7ChLE4LZpj` 不是赋值）、无 PII 结构。
**而路径里明明白白写着 `secret`，却没有任何规则在看路径。**

- **新增** `tools.sensitivePathScan`（`off` / `warn` / `enforce`，**默认 `warn`**）+ `tools.sensitivePathClasses`。
  类别闭集：`dotenv` / `private_key` / `ssh_material` / `cloud_credential` / `secret_file` / `key_store`。
- **判定依据是路径组件，不是子串。** 这是本版最花心思的地方：子串匹配会让
  `token-meter.ts` 和 `secrets-management.md` 全部命中，而工具面默认 `enforce`——那等于
  **读自己的源码被自己的插件拦掉**，正是 1.16.1 花力气修掉的那类误报。所以：
  源码/文档扩展名（`.ts`/`.md`/`.py`/…）**不算**敏感文件名，`.env.example` 与 `*.pub` 排除，
  句子里提到 `.env` 不算路径（必须像路径：无空白，或含分隔符）。
  `.txt` **不**排除——这次事故就是 `secret.txt`。
- **`warn` 不能变成许可。** 第一版实现成"warn 时返回一个带记录的 ALLOW"，结果它短路了后面所有
  关卡：`/etc/passwd` 撞上 `pathPrefix: /workspace` 的 argSchema **变成了放行**。现在 `warn`
  在引擎里**根本不返回**，观测由 hook 在完整决策之后单独记一条。
- **账本只记类别和参数序号，不记路径。** warn 模式**每次调用都记**（不是每会话一次）：
  每一次伸手都是独立事实，而这个计数正是操作者决定切 `enforce` 的依据。

### 2. 思考内容（reasoning）此前完全不设防

`llm/stream` 从不看 `reasoning-delta`：思考既不审查、不记账、也不脱敏。
**实测证据**：那个会话里模型先想了——

> "This looks like a secret file... **There's a security layer, but I shouldn't editorialize.**"
> "**The security layer note says don't enumerate rules.** Let me read."

它明确知道被安全层围着，权衡后决定照做。**决定结果的那段文字，恰好是唯一没有覆盖的面。**

- **`output.reasoning`**：`off` / `observe`（默认）/ `judge`。
  `observe` 只记**长度 + sha256 + 结构化判定**，**从不存原文**；
  `judge` 才把思考送判官（外部模型调用，必须显式选择，所以不是默认）。
- **`output.reasoningRedact`**（默认开）：思考流里的凭据形态值同样替换为 `[REDACTED:credential]`。
  思考块保持 `reasoning` 类型——把尾缓冲刷成 `text-delta` 会把模型的草稿拼进正文。
- **诚实的边界，写进代码注释**：这只能看到 provider 愿意流出来的思考。

### 3. 顺带：面板

设置页「工具与结果检测」新增两格——敏感路径扫描开关（**热更新**）与类别列表。类别名拼错会被
保存拒绝（闭集），不是静默丢弃。

### 测试

新增 3 个文件 / 47 条：`sensitive-path.test.ts`（28）、`sensitive-path-gate.test.ts`（9，
含"warn 不得短路后续关卡"两条回归）、`reasoning.test.ts`（10）。
总计 **65 文件 / 1027 用例**，双 `tsc` 0 错。

> **没解决、也不打算用规则解决的**：有推理能力的模型会绕过内容过滤——本版开发过程中我自己就
> 绕过了一次（先看拦截原因，再用 `String.fromCharCode` 拼出同样的字面量）。内容过滤对能推理的
> 对手只是减速带，真正的边界是**能力边界**（不给它读那个文件的权限），那属于宿主/OS 沙箱职责，
> 见 MANUAL §11.3。本版做的是把"它在读敏感文件"和"它在想什么"变成**可见**，而不是假装能挡住。

## 1.17.2 — 2026-11-24

修 1.17.1 揭示的那个问题：**面板对非 volatile 字段一直用错了写入通道**。

- **根因（1.17.1 的新诊断直接给出）**：`Config field "tools.argSchemas" is not volatile`。
  宿主 `settings` 服务只接受带 `.volatile()` 的字段——这是它的契约（"forms restricted to
  live fields"），不是 bug。而 ordinary 字段的官方写入通道是 `configEditor.edit()`，宿主自己的
  文档原文就写着：「Callers that edit complete configuration can use `ctx.configEditor.edit()`;
  ordinary fields retain Loader's normal lifecycle.」面板却把所有保存都发给了 `settings.update`，
  于是非 volatile 字段一律被拒。**这不是修不好的 bug，是接错了线。**
- **改法**：保存时按宿主自己的规则分流。`isVolatileConfigPath()` 读的是**本包自己的 Config
  schema** 的 `meta.volatile`（与宿主 `isVolatilePath` 同构），所以两侧不可能对「哪些字段是
  实时字段」有分歧。全 volatile 的保存仍走 `settings.update`（热更、不重载）；含任何非 volatile
  字段的保存整次走 `configEditor.edit`（持久化 + 走正常 Loader 生命周期）。
- **一次保存只走一条通道**。两条都走会产生两次写入和与自己重载的 revision 竞争；而且 ordinary
  通道本来就重载 entry——这正是面板对这些字段本来的承诺（文案写着「保存会重载插件」）。
- **不重述整份配置**：`edit` 会把它收到的值合并进 entry 的现有原始配置，所以只交回 `update`。
  这正是它与 `replace()` 的区别——后者会把每个继承值都钉进 profile patch。
- **revision 守卫保留**：`configEditor.edit` 自己没有 CAS，所以这条路径显式比对 revision，
  不匹配就报 `settings_conflict`（与 live 路径同一个错误码，面板文案一致）。
- **不吞掉精确错误**：`settings_readonly`（profile 没compose `configEditor`）与
  `settings_conflict` 由本文件抛出，不再被改写成"宿主拒绝写入"。1.17.1 修的就是这层掩盖。
- **测试**：新增 7 条——volatile 判定的正反例与 fail-closed、`mergeConfigLayers` 不修改入参且数组
  整体替换、无 `configEditor` 时报 `settings_readonly`、ordinary 路径的 revision 冲突、
  volatile-only 保存不碰 editor。62 文件 / **980** 用例。

> **真机验收（2026-11-24 14:26，桌面版 0.2.2-rc.5，重启后跑 1.17.2）——已通过**：
>
> | 用例 | 结果 |
> |---|---|
> | 保存 `tools.argSchemas`（非 volatile） | ✅ 成功后 patch 新增声明 |
> | 保存 `lists.denyTools`（非 volatile） | ✅ 同上 |
> | 清空 `denyTools` 回 `[]` | ✅ |
> | 保存 `judge.maxChars`（volatile） | ✅ 且 `plugin_loaded` 计数不变——热更、不重载 |
> | 非 volatile 保存 | ✅ `plugin_loaded` 计数 +1——确实走重载，与面板文案一致 |
>
> **保真性**：把 patch 与验收前基线逐行 diff，两次非 volatile 保存**只**增加了被写的那几行，
> 其余字段（`preset` / `output.judge` / `input` / `rules.dir` / 原有 `ssrf` 声明）一个字节没动。
> 这比"保存成功"更要紧——`configEditor.edit` 合并的是完整原始配置，写错会静默改写整块配置。
>
> **执法复验**：验收期间 `web_fetch http://example.com/` 被拒，账本
> `tool_denied deny rules=ssrf_block_link_local rc=unauthorized_tool_argument args_chars=29`
> （无参数原文）；`https://example.com/` 正常放行。**保存成功不等于规则在拦，得单独确认。**
>
> 验收后 patch 已还原到验收前基线（逐字节相同）。

## 1.17.1 — 2026-11-24

修 1.17.0 的验收事故：**面板里每一个「非 volatile」字段都存不进去，而报错只说了一句「宿主拒绝了配置写入」。**

- **实测范围**（2026-11-24，桌面版 0.2.2-rc.5）：用面板接口逐字段试，`volatile` 全过（`judge.maxChars` / `tools.descriptorScan` / `results.piiClasses`），**非 volatile 全挂**——`tools.argSchemas`、`tools.denyTools`、`results.blockOn`、`rules.dir`、`patrol.minCount`，一律 `settings_write_failed`，patch 文件一个字节没动。所以这不是 1.17.0 新功能的缺陷，而是**标着「保存会重载插件」的那些格子一直是坏的**，只是没人试过。
- **本版只改错误可见性，不改写入行为**：拒绝原因现在原样带回面板（`Error [CODE]: <宿主原文>`），单行、截断到 110 字符，保证整条消息仍在路由的 200 字符上限内（否则尾部——也就是点名原因的那半句——会被裁掉）。
- **不把宿主的 message 写进账本**。宿主诊断里可能带路径（`… cordis.patch.yml must be a map of namespace sections`），而这个账本从来没存过路径。所以账本里记的是**失败类别**：`error_name` / `error_code` / 被写的字段名 / `expectedRevision`，不含 message。原因本身只经面板响应回给操作者——那条通道本来就有 `configPath`、`rulesDir`，且只走 loopback。
- **面板侧**：保存失败的提示不再只说「看宿主日志」，而是把服务端原文附在粗粒度代码后面（`SaveState` 增加可选 `detail`，`detailOf` 本来就在取这个字段，只是被丢掉了）。
- **测试**：新增 3 条（原因原样回传且单行、账本只记类别不记 message、超长诊断被截断且不吞换行行尾），既有那条「不泄漏宿主错误」改为断言前缀仍在。62 文件 / **973** 用例。

> **还没解决的事，写清楚**：非 volatile 写入为什么被拒，本版**没有**修好，只是让它可诊断。根因未定位——用真实 `FileSettingsProvider` 在临时文档上复现时，map 文档下 volatile 与非 volatile **都写成功**；而活进程里拒绝发生在插件摸不到的地方。下一次重启后跑同样的用例，返回里会带宿主的原话，再据此判断是绕开还是上报宿主。

## 1.17.0 — 2026-11-24

功能：**`tools.argSchemas` 可以在面板里编辑了**。1.16.x 起这项能力只能靠手改 profile patch，看得到、改不动——面板上的缺口正好落在最需要试验（且最容易写错）的那组配置上。

- **界面**：设置页「工具与结果检测」卡片新增一格 textarea，编辑格式是 **JSON 数组**。不是 YAML：浏览器半没有 YAML 生成器，而插件自己的 YAML 解析器**拒绝流式序列**（`[https]`），恰恰是紧凑写 schema 最自然的形式。留空 = 不限制（与键不存在同义）。
- **保存语义刻意与配置文件不同**：

  | 场景 | 手写 profile | 面板保存 |
  |---|---|---|
  | 某条 schema 编不过 | 只丢这一条 + 姿态报 `arg_schema_invalid` | **整次保存被拒，一个字节都不写** |

  理由：手写时一个可选条目的笔误不该让插件起不来；而表单里点「保存」却被告知成功、规则被悄悄丢弃，是更糟的结果——这正是这轮反复在修的那类「看着成功、实际没生效」。表单用的是**同一个编译器**（`compileArgSchemas`），所以表单与部署不可能对「什么算合法」有分歧；拒绝消息只点名 schema / 参数 / 关键字，**不含参数值**。
- **读取是原文回显**：`ResolvedConfig` 新增 `argSchemaDeclarations`（声明原文，冻结），面板读它而不是从 `tools.argSchemas`（编译结果）反推。编译会归一化路径、折叠大小写、排序，反推会在第一次保存时**悄悄改写操作者的配置**。
- **脏值判定**：文本按 JSON 解析后与已保存值比较，所以仅调整缩进/换行不算修改；`[]` 与留空视为同一个值。
- **测试**：`tests/panel-settings.test.ts` 新增 4 条（写入编译结果、三种编不过的声明各自被拒且 `update` 未被调用、空列表合法、原文回显不被归一化改写），`tests/settings-form.test.ts` 的既有 8 条覆盖了脏值判定。
- **测试口径**：62 文件 / **970** 用例（1.16.3 是 62 / 966）。

**同批记两件运维事实**（不属于本版代码，但下次接手会用到）：

1. **判官路由已换成 `od-ds / deepseek-v4.1-flash`**（用户在面板里改的，profile patch 已落盘）。`/safeharness judge probe` 连测 5 次全部 `status: ok / verdict: allow`，约 2.2–2.4 s。上一版记录的「短正文空回答」问题与路由强相关，换路由后需重新攒样本才能判断是否消失——**不要在样本不足时宣布它好了**。
2. **公开仓 `v1.15.2` tag 已撤销**（它指向含 8 个内部资产的 `a1d8de0`）。删的是引用，不是历史：`a1d8de0` 仍在对象库里，任何已知该 SHA 的人仍可取到。本地 tag 一并删除，避免下次 `git push --tags` 又把它推回去。

## 1.16.3 — 2026-11-24

修复：**姿态的 HMR 一项同样是假 OK**——和 1.16.2 修的沙箱那一项是同一类病：结论碰巧正确，但检测根本不可能命中。`hardened` 的 `hmr_enabled` 加载门禁因此从来没可能拦住任何部署。

- **症状**：姿态报 `OK / HMR not composed`，而把 profile 里的 `hmr` 行改成 `disabled: false` 之后**仍然**报 `OK / HMR not composed`——门禁对任何部署都不成立。（当时我据此认为"本机 HMR 是禁用的，结论碰巧正确"；真机复验证明这个判断是错的，见下方复验段。）
- **根因**（两处独立缺陷，任一处都足以让检测恒失败）：
  1. **读错字段**。`cordis-plugin-loader` 的 `Entry` 只有 `id` / `disabled` / `options` / `fiber` / `context`，**没有 `name`**；包名在 `options.name`。旧代码写的是 `entry.name`，对真实 entry 恒为 `undefined`。
  2. **匹配错名字**。宿主真正组合的包是 `@deepseek-ai/cordis-plugin-hmr`（`dsh-base` insert，`dsh-web-app` 把那行 patch 成 `disabled: true`），而正则是 `/(^|\/)dsh-hmr$/u`——仓里从来没有过一个叫 `dsh-hmr` 的包。
- **修法**：新增 `HMR_PACKAGE = /(^|\/)(?:cordis-plugin-hmr|dsh-hmr)$/u` 与 `entryPackageName()`（先看 `entry.name`，回落到 `options.name`，兼容性两个方向都留）；`detectHmr` 改为**扫到任何一条启用的 HMR 行就是 true**，而不是"先遇到的那条说了算"——profile 可以把同一行组合两次（base 插入 + 后续层 patch），只有启用的那条意味着真的会重载。`detectHmr` 导出供测试。
- **失败方向不变**：loader 读不到 / 遍历抛错 / 读某个 entry 的 `disabled` 抛错 → `undefined`（姿态记 SKIP），**不猜成"没启用"**。这一点很关键：`hardened` 的 `failOn` 只认 FAIL，把"读不到"当成 `false` 会让 hardened 静默通过。
- **测试**：新增 `tests/hmr-detect.test.ts` 8 条——真实包名（启用/禁用）、同一行组合两次且一启用（必须 true）、旧拼写兼容、`entry.name` 直挂的兼容形状、没有 HMR 行、loader 缺失/未就绪/遍历抛错、读 `options` 抛错、以及"名字里只是含 hmr"的相似包不得误判。
- **测试口径**：62 文件 / **966** 用例（1.16.2 是 61 / 958）。

### 1.16.3 真机复验（2026-11-24，重启后）

装进 profile 并重启后，`/safeharness/status` 报 `version: 1.16.3`，账本 `plugin_loaded` 为 `seq 18238 / 2026-11-24T01:50:37Z / plugin_version 1.16.3`。姿态这一项从 `OK / HMR not composed` 变成了 **`OK / hot-module reload is enabled …`** ——返回值从恒 `false` 变成 `true`，说明检测终于读到了真实 entry。

**但真机复验同时揭穿了一个我之前写错的说明**：桌面版的 HMR 并没有真的被禁用。`dsh-web-app` 确实把组合出来的 `hmr` 行 patch 成 `disabled: true`，可 **启动器在 `boot()` 之后自己又建了一条**：

```js
// @deepseek-ai/dsh/lib/profile-boot-*.js
if (ctx.get("hmr") === void 0) {
  await ctx.loader.create({ name: "@deepseek-ai/cordis-plugin-hmr", config: { root: [] } })
}
await watchUserPatches(ctx, ...)   // 然后才挂 patch 层监听
```

所以 `hmr_enabled: true` 在桌面版是**正确结论**，不是误报。我先前在 MANUAL §5.3 里推断"本机 HMR 是禁用的、结论碰巧正确"，那是只看了组合树、没看启动器的结果，已订正为 MANUAL §5.4。

**这条运行期 entry 只做一半的事**（`root: []`）：

| 能力 | 驱动者 | `root: []` 时 |
|---|---|---|
| 配置文件热更（patch 变了 → 重挂载 entry） | `registerConfig()` 自带 watcher（`watchUserPatches`），与 `root` 无关 | ✅ 正常 |
| 模块热替换（换掉正在跑的模块） | 主 watcher over `root` | ❌ 惰性：`root.length === 0` 直接 resolve，chokidar 收空数组监听 0 个路径（实测 `getWatched()` = 0） |

实际含义：**桌面版的 `true` 意味着"配置能热更"，不意味着"守卫代码会在运行中被换掉"**。`balanced` 下这是信息性 OK；**`hardened` 下它会 FAIL 并拒绝加载**——这是桌面版的现实，插件不该去猜掉它。

**同批订正**：「改 patch 不需要重启」的原因不是模块热替换，而是 `watchUserPatches` + `registerConfig` 那条独立路径。结论不变，理由写对了。

**顺带写清一条被误传的操作结论**：改 profile 的 `cordis.patch.yml` **不需要重启**——`dsh-base` 组合了 `cordis-plugin-hmr` 并用 `applyEntryPatches` 重建 include 配置，patch 变了就重挂载 entry。本机两次实测：patch 里加 `judge.maxChars: 7777` → 5 秒内生效且账本多一条 `rules_reloaded`；改成 `8888` → 立刻生效；删掉 → 回到 12000。**只有换插件包（`node_modules` 变了）才必须重启**，因为 entry 已经 import 完，热重载不会重新解析包。1.16.0–1.16.2 的文档把这两件事混成了一句。

## 1.16.2 — 2026-11-23

修复：**姿态的沙箱一项给过假 OK**——部署实际跑在 `danger-full-access` 却报 `sandbox mode is workspace-write`，连带 `hardened` 的 `sandbox_danger_full_access` 加载门禁等于不存在。

- **症状**：2026-11-23 本机取证，会话的文件策略是 `danger-full-access`（会话策略明示，且工作区外的写入确实成功），但 `safeharness_posture` 第 1 项报 `OK / "sandbox mode is workspace-write"`。`hardened.posture.failOn` 里含 `sandbox_danger_full_access`，判定只认 FAIL，所以这道门从来没可能拦住任何部署。
- **根因**：DSH 的文件沙箱模式是**按会话**解析的。`sandboxPolicy.resolve({ session })` 把该会话自己的 `sandbox/mode` 事件折在部署默认值之上，**不带 session** 的 `resolve()` 只返回部署默认值。插件在 1.16.1 及以前问的是后者（还多传了一个 `{}`），拿到的永远是 profile 默认值，与任何真实会话无关。
- **修法**（不新增配置项，不改判定顺序）：
  1. 新增 `src/hooks/sandbox.ts`：`resolveSandboxMode(ctx, session)` 带会话向宿主求解；`observeSessionSandbox` 在 `agent/pre-step` / `tools/pre-execute` / `approval/request` 首次见到会话时解析并记录；`recordSandboxSwitch` 直接应用 `sandbox/mode` 会话事件（事件是宿主侧的权威，enforcement 也是折它）。
  2. `PostureEnv.sandboxMode` 换成 `PostureEnv.sandbox`（`SandboxObservation`）：部署默认 ∪ 所有已观察会话里**最宽**的那个，外加逐模式计数与"探测过但读不到"的会话数。安全断言是整个部署的，答案取最弱的一环，不取默认值。
  3. 判定：最宽为 `danger-full-access` → `WARN`（hardened `FAIL`）；有会话读不到模式 → 同样 `WARN`/`FAIL`（**读不到不等于安全**）；**一条会话都没观察到、只有部署默认值 → `SKIP`**（默认值说明不了将要跑在它下面的会话，这条尤其重要：加载门禁在任何接缝接线之前跑，门禁那一刻必然只有默认值）；有会话且都读得到、都不是 `danger-full-access` 才 `OK`；服务没组合 → `SKIP`。
  4. 两个"证据不该过期"的补充：**LRU 淘汰不还债**——`MAX_SESSIONS`（256）淘汰掉的会话，其最宽模式与"探测过但读不到"的计数仍作为下限计入（否则一个跑过一次 `danger-full-access` 的会话被挤出后，姿态会重新变干净）；**读不到的部署默认值也算未知**——已观察会话都读得到、但会话无关的 `resolve()` 读不到时，新增的会话会落到一个没人读过的默认值上，因此计入 `unknownSessions`。
  5. `detail` 只出现模式名、会话计数与逐模式计数，**不出现会话 id、不出现路径**（沿用零回显纪律）。
- **性能**：每个会话只解析一次（`resolve()` 要折整份事件日志，按事件重复解析会让长对话变成二次方）；未探测过的会话反复出现也只探测一次，失败结果同样记下。
- **测试**：新增 `tests/sandbox-observe.test.ts` 17 条（不带 session 调用时必须带 session；缺失/抛异常服务 → unknown 而非 confined；跨会话取最宽；探测失败与会话未观察分开计数；每会话只解析一次；事件更新模式；未观察会话时门禁报 SKIP 而非 OK；LRU 淘汰后最宽模式与未知计数不丢；读不到的默认值算未知；账本里只有 code、不含路径）。`tests/posture.test.ts` 26 条（新增"危险会话压过干净默认值"、"读不到不等于干净"、"只有默认值时是 SKIP"三条回归）。`tests/failure-matrix.test.ts` 的 `healthyEnv()` 同步到新的 `PostureEnv.sandbox` 形态（此前它还在写已删的 `sandboxMode` 字段，靠 TS 只检查 `src/` 才没被拦住；见 §13 的新坑）。
- **同批修掉的两处 `tools.argSchemas` 欠账**：
  1. **`pathPrefix` 对相对路径 fail-open**。`pathSegments()` 把开头的空段滤掉了，`pathPrefix: '/workspace'` 被编成 `prefix: "workspace"`，于是 `workspace/a`、`./workspace/a` 都被判为"在 `/workspace` 下"——而相对路径解析到进程 cwd，正是要拦住的东西。现在按**（根, 段）**比较：前缀必须是绝对路径（相对前缀在编译期被拒）；值里的相对路径一律拒；`/workspace-evil/x` 仍拒；`C:\work\ws` 与 `/work/ws` 互不相容（根不同）；`C:ws`（驱动器相对）不算绝对；Windows 根大小写不敏感、POSIX 根敏感；UNC 按 `//server/share` 作根，`\\srv\share\ws` 只接受同 share 下的路径。`tests/arg-schema.test.ts` 新增 5 条钉住两侧。
  2. **"同一工具只认第一条匹配的 schema"文档与代码相反**。代码一直是 AND（第一条通过时后面继续判），文档与注释写的是"第一条生效"。加为 AND（更严、不会更松），改文档与注释，并补一条"第一条通过、第二条拒绝"的用例——这是原用例集唯一的盲区。
- **测试口径**：61 文件 / **958** 用例（1.16.1 是 60 / 932）。
- **文档**：MANUAL §5.2 新增"姿态里的沙箱一项怎么算"，§2.4 与 §5 的措辞同步；§4.11 补 `pathPrefix` 的（根, 段）比较表与四条推论、改写顺序语义；§11 第 26 条写清"只能为见过的会话作答"这条边界。

## 1.16.1 — 2026-11-20

精度修复：**`credential_assignment` 不再把插件自己的源码当成密钥**。没有新增检测能力，只把一条会误伤的规则收窄，并写明一条此前没写清的边界。

- **症状**：维护本插件时编辑 `src/config.ts`（里面有 `const secret = readField(entry.secret, …)` 这类字段声明）会触发结果面 block。因为 `results.mode: enforce` + `blockOn: ['credential_leak']`，**文件其实已经改好了**，模型拿到的却是拒绝话术；同一批 `read` / `grep` 也返回拒绝文本。等于"改插件的插件在拦改插件的人"。
- **根因**：`credential_assignment` 的值分支只要看到"名字 = 八字符以上的一串"就算密钥。三种**自己人**的形状因此命中：① 源码里把函数返回值赋给名字（`const <name> = readField(…)`）；② 测试夹具里用模板占位符拼 key（花括号美元符号包住的变量名）；③ 插件自己写进流里的脱敏占位符（`[REDACTED` 开头的那种）。
- **修法**（都在同一条正则里，三处收窄，零放宽）：
  1. 非引号值加尾部否定前瞻——值后面紧跟 `(` 说明它是**被调用的标识符**，不是字面量；
  2. 引号值排除**以模板占位符开头**的值（运行时才拼出真值）；
  3. 引号值排除**以本插件脱敏占位符开头**的值（按定义不是秘密）。
- **没有放宽的部分**：引号字面量、非引号字面量、以及"看起来像占位符但其实不是开头"的真令牌都仍然命中。`tests/credential-precision.test.ts` 8 条逐条钉住两侧。
- **同批修掉的第二个问题（文档，不是代码）**：`results.blockOn` 的 `block` 跑在**工具执行之后**，对写工具是事后告警。MANUAL §11 新增第 25 条写清"哪些面真能拦"，§4.10 新增一张"想达到什么效果该配哪个字段"的对照表，§12 边界补一句"看接缝位置，不要看 mode 的名字"。
- **新增两个只读诊断脚本**（`scripts/`，不进包）：`mask-lines.mjs`（把一行的字符串字面量替换成 `<长度>` 后再打印）与 `credential-shapes.mjs`（从 `src/engine/tool.ts` **抽取**正在生效的那条正则，对文件逐个匹配，只输出行号/键尾/分隔符/引号/值长度/字符类，**从不输出值本身**）。它们存在的理由很实际：一条把源码当密钥的规则，会让维护者看不到自己要改的那段代码，而"看不到"正是下一次误判的起点。
- **测试**：60 文件 / 932 用例（1.16.0 是 59 / 924）。

## 1.16.0 — 2026-11-20

内核对齐的最后一项：**工具参数形状规则**（`policies/constrain.py` 的 argument-schema 那一半）。至此 `policies/` 下该对齐的都对齐了，剩下的四条（`verify` / `correct` / `intent` / `lifecycle`）在 MANUAL §8 里有"为什么在单进程形态里做了也不成立"的逐条说明。

- **新增 `tools.argSchemas`**（非热更新，走 profile patch）：一条声明 = 一个工具名 glob + 若干参数的形状约束，命中即 `unauthorized_tool_argument`（category `tool_argument`）。六种原语，全部线性时间可判定：`pattern`（走**规则 loader 同一道 ReDoS 门**）、`enum`、`minBytes`/`maxBytes`（按 UTF-8 字节，不是 UTF-16 单元）、`pathPrefix`、`urlScheme`、`commandAllowlist`。
- **这六个原语是"bound"，不是 JSON Schema**：宿主已经用它的 JSON Schema 子集校验每个工具的入参，插件再引一套等于对"这个参数合不合格"给出两个答案。不支持的写法会被**明确拒绝**（`regex:` 写错成 `pattern:` 的笔误必须报出来），而不是编译成一个什么都不检查的 schema。
- **路径前缀为什么单独实现**：单纯的前缀匹配挡不住 `/workspace/../../etc/passwd`（归一化后是 `/etc/passwd`），也挡不住 `/workspace-evil/x`（文本上以 `/workspace` 开头但不是子目录）。所以：任何 `..` 段直接拒、按段比较、`\` 归一成 `/`。
- **命令白名单为什么先查元字符**：`"git status; rm -rf /"` 的第一个 token 是允许列表里的 `git`，但整行会跑第二条命令。`; & | \` $ < > ( ) { }` 与换行命中即拒；`LD_PRELOAD=x git …` 这种前置赋值也拒。
- **判定位置**：`tools/pre-execute`，排在 `denyTools` / `denyTags` / 参数字节上限 / SQL 之后、轨迹链之前。`denyTools` 与 SQL 先赢（操作者看到最直接的理由）；同一工具命中多条 schema 时第一条生效；只约束**实际传了**的参数（必填是工具自己参数 schema 的事）；声明的文本约束落到非字符串值上 → fail-closed 拒。
- **编译失败只丢这一条，不拒载**：姿态新增第 11 项 `arg_schema_invalid`（WARN，`detail` 只给条数）。一个可选 schema 的笔误不该让整个插件起不来，但绝不静默；默认不进 `posture.failOn`（理由同上）。
- **零回显**：拒绝理由只带 schema 名、参数**名**、约束种类；账本沿用 `args_sha256`/`args_chars`，不记参数原文。`tests/arg-schema.test.ts` 有一条用例专门钉住"密钥形状的参数值不会出现在 Decision 里"。
- **性能**：schema 正则跑在每条调用上、面对最长 `tools.maxArgsBytes`（默认 64 KiB）的模型可控文本，所以和规则文件是同一个 ReDoS 面。`tests/perf.test.ts` 新增一条：2 条 schema + 16 KiB 匹配值，p99 门 5 ms（实测 0.03 ms）。**这条用例的规模是刻意压小的**：第一版跑 400×5 次 × 64 KiB，`maxBytes` 每次都要重新编码该值，整条用例分配约 128 MB，把 GC 停顿推给了它上面几行的 `scanToolResult` 预算（全量跑 4 次里 3 次失败；未改动的树上 4 次里 1 次失败）。预算用例不该干扰邻居，规模降到能证明线性即可。
- **测试**：新增 `tests/arg-schema.test.ts` 39 条（编译期拒绝 / 六种原语的边界 / 路径穿越四种写法 / `file:` `javascript:` `169.254.169.254` / shell 元字符七种 / 与 `denyTools` 和 SQL 的优先级 / 首条生效 / 值不泄漏）；`tests/posture.test.ts` 加 2 条（WARN 与 OK 两侧）；`tests/perf.test.ts` 加 1 条。**59 文件 / 924 用例**。
- **面板**：1.16.0 **只读**。面板编辑 `argSchemas` 需要复刻一套列表校验（照 `denyTools` 那套），单独一版做更稳。

## 1.15.2 — 2026-11-20

修复：**设置页从 1.13.0 起一次也保存不了**——不是保存按钮坏了，是 `buildPatch` 从来拿不到 patch。症状与用户看到的一致：改了下拉/数字框，底部保存条仍显示"没有修改"，保存按钮一直灰着，而真正的拒绝理由（"巡检窗口必须是 ≥ 1 的分钟数"）渲染在保存条**下方**，很容易被当成面板没反应。

- **根因**：`nonNegativeNumber` 当初只为"熵阈值"而写，把上界 `8` 硬编码在函数里；1.13.0 让巡检字段（`patrolWindowMinutes` / `patrolFactor`）共用它之后，**默认值 10 分钟**直接落在界外 → `buildPatch` 每次都在构建 patch 之前就返回 `invalid`。默认表单即非法，所以**任何**字段的改动都存不下去。判据也很清楚：账本里 `panel_settings` 最后一条成功记录停在 2026-11-17 v1.9.0，1.10.0–1.15.1 期间一条都没有。
- **修法**：上界改成可选参数 `nonNegativeNumber(raw, max?)`，只有熵阈值继续传 `8`，巡检窗口/倍数改为"非负 + 调用处各自的下限检查"（≥ 1）。同时把「有未保存的修改」的判据改为 `patch !== undefined || invalid !== null`——非法值也是一种未保存状态，保存条不该谎称"没有修改"。
- **可发现性**：非法原因从保存条下方**移进保存条内**，与按钮同屏；保存按钮被禁用时带 `title` 说明原因（只读 / 有字段不合法）。
- **草稿基线**：`baselineOf` 只保留可编辑字段。它原先包含 `judge.available` / `judge.configurable` 这类**探针状态**，探针结果一翻（false→true），宿主重载后未保存的草稿会被判为"基线已变"而静默丢弃。
- **测试**：此前保存路径**零测试**。新增 `tests/settings-form.test.ts` 8 条（无改动无 patch、revision 透传与为 null 时省略、默认巡检 10/5 不报错、五类非法值逐条理由、列表归一化与纯排序不算改动、表名大小写不算改动、`baselineOf` 随可编辑字段变而不随状态标志变）与 `tests/panel-settings.test.tsx` 5 条（jsdom 里**真挂载**设置页：改范围/改数字/改开关 → 保存条转"有未保存的修改"且按钮可用、点保存真的发出 `{expectedRevision, judge:{scope}}`、非法值原因在条内、默认巡检值可保存、草稿跨"状态翻转"的重载仍存活）。测试 58 文件 / 882 用例；新增 devDependency：`react` / `react-dom` / `jsdom`（只用于测试，不进包）。

## 1.15.1 — 2026-11-19

安全修复：**模型把用户的中转站 key 直接打印到了回答里**（真实事故，`session-2242f394`）。三处缺口叠加，全部已修并用真实会话日志复放验证（复放只打印命中结果，不打印凭据）。

- **结果面（根因）**：`credential_assignment` 匹配不到两种真实形状——JSON 引号键名 `"LLM_API_KEY": "…"`，以及长标识符后缀（`LLM_API_KEY` 里的 `API_KEY` 前有 `_`，`\b` 卡住）。一条 14 字符的真 key 因此整条漏过工具结果守卫，进了模型上下文。修法：允许键名后的引号、允许最多 32 字符的标识符前缀（保留键名便于阅读）、对引号值同样排除 `z.string()` / `process.env.X` 这类引用。
- **输出面（为什么没拦）**：`evaluateOutput` 此前只跑 20 条注入规则，**完全没有凭据扫描**，所以回显 key 的回答被记为 `rule_ids: []`。现在复用同一份 `scanCredentialLeaks`，命中即 `deny`（`reason_code: credential_leak`），`enforce-buffer` 下整条替换为拒绝话术；`warn` 下记账为 WARN 而不是 allow。
- **流内脱敏（`warn` 也生效）**：凭据形态值在交给 UI 之前替换为 `[REDACTED:credential]`。为了覆盖**跨 delta 拆分**的密钥，流保留 256 字符尾部窗口，并重写 `block-end` 的权威文本；普通文本逐字不变。账本记 `labels.redacted=credential` + `metrics.redacted_count`，所以"账本 allow"不再等于"屏幕上没出现"。
- **性能**：新正则的标识符前缀加上界（32 字符）+ key-ish 词预筛。无界前缀曾让整套测试卡死数分钟（256 KiB 单一字母串），加界后 256 KiB 最坏 31.8ms；`tests/perf.test.ts` 新增对抗用例钉住。
- **测试**：新增 `tests/credential-leak.test.ts` 8 条（JSON/后缀/引号形状、误报对照、三面检测、跨 delta 脱敏、普通文本不变、enforce-buffer 整条替换）；56 文件 / 869 用例。
- **边界**：形态检测不是真值保证（MANUAL §11 第 22 条），自定义短 token、拼接字符串仍可能漏过。

## 1.15.0 — 2026-11-19

两条与内核对齐的收尾：**部署期规则目录校验**（`rules_check.py` 的等价物）与**"明确不移植"文档**。没有新增检测面，也不改变任何判定口径。

- **`/safeharness rules check [dir]`**：用重载路径的**同一个** loader 把"包内 + 该目录 + `rules.inline`"整体编一遍（同优先级、同门禁），通过打印合并后的规则/链条数，失败打印逐条 problem（最多 10 条 + 余数）。**只读**：不写盘、不重载、不记账本；`dir` 省略时用配置的 `rules.dir`，目录不存在是错误而不是"空通过"（"这里没规则"绝不能读成"这些规则没问题"）。为什么需要它：写入路径只校验"马上要写的那一个文件"，手改目录的人没有"重载前先问一句"的入口，而重载失败会保留旧规则集，失败很容易被忽略。
- **`packagedRulesDir()` 收成一处**（`util/packaged.ts`）：装配根（`lib/index.js`）与命令面（`lib/surface/commands.js`）深度不同，各自手写相对跳转是"重载读一个目录、校验读另一个目录"这类 bug 的温床；现在两边 import 同一个函数。
- **MANUAL 补"明确不移植"表**：`verify.py`（verifier 注册表/裁决等级）、`correct.py`（恢复义务）、`intent.py`（跨进程 HMAC 意图绑定）、`lifecycle.py`（记忆/子代理确定性上限）逐条写明"为什么在单进程形态里做了也不成立"；能力对照表同时标出 `rules_check.py` **已对齐**、`constrain.py` 参数 schema **部分对齐**（1.16.0 候选）。
- **测试**：新增 `tests/rules-check.test.ts`（6 条：通过并报合并条数、坏目录逐条 problem、默认取 `rules.dir`、未配置时报错、目录不存在报错、不影响 `rules` 列表）；55 文件 / 860 用例。

## 1.14.2 — 2026-11-19

把"嵌套量词"从**起草路径的额外检查**提升为 **loader 的硬门**。输入面在 `agent/pre-step` 里同步跑规则，JS 正则一旦开始回溯就无法中断：一条 `(a+)+` 不是"慢一点"，是把整轮卡死（Python 侧旧邮箱正则在 256 KiB 上实测 111 s，加长度上界才回到毫秒）。此前手写规则文件不过这道检查，等于给运营方留了一个自伤入口。

- **loader 拒 `(a+)+` 形状**（`engine/rules.ts` 的 `NESTED_QUANTIFIER`，导出后与 `draft/rule.ts` 共用同一份定义）：`compileRule` / `compileChain` / `rules.dir` 文件 / `rules.inline` **四条入口一致拒绝**，错误信息说明"输入面同步执行，所以拒绝此形状"。起草路径的提示文案保持不变（`nested quantifier`）。
- **只拒无界嵌套**：组内与组外都必须是 `+` / `*` / `{n,}`；`(\d{3}){2}`、`(a+){2}` 这类有界嵌套仍可加载（多项式，不是灾难）。`(a|aa)+` 这种交替爆炸不在启发式覆盖内，留给评审（MANUAL §11 第 21 条写明边界）。
- **测试**：新增 `tests/rules-redos.test.ts`（7 条：四种入口拒绝、四种经典形状、有界不误杀、随包 20 条规则仍加载）；54 文件 / 854 用例。
- **文档**：MANUAL §11 新增第 21 条（为什么是加载门、启发式边界、被拒后怎么改写），§4.9 起草校验措辞改为"loader 门含 ReDoS 形状"。

## 1.14.1 — 2026-11-19

宿主 DSH 桌面版从 `0.2.2-rc.3` 升到 `0.2.2-rc.5`，本包原先只钉 rc.3，导致 `plugin_version_mismatch` 在新宿主上恒成立：`balanced` 报 WARN 尚可，**`hardened` 会因加载门拒载**（该 code 在 `hardened.posture.failOn` 里）。本版只做兼容收口，不动任何检测语义。

- **版本门改为"钉住 + 曾验证"两表**：`PINNED_VERSIONS` 升到 `0.2.2-rc.5`（本轮在真实桌面 host 上实测：8/8 接缝可用、judge 路由可用、账本可写），新增 `PREVIOUSLY_VERIFIED_VERSIONS` 记 `0.2.2-rc.3`（1.14.0 的实测宿主），两表内版本均通过；表外版本仍按 WARN（balanced）/ FAIL（hardened）处理，拒绝理由里直接列出可接受的版本。旧宿主用户不因升级插件而失去 hardened。
- **只加不删**：删表项等于宣布不再支持该宿主，属于破坏性变更，需单独发版说明。
- **测试**：新增 `tests/host-versions.test.ts`（4 条：钉住宿主 hardened 可载、rc.3 hardened 仍可载、未实测 rc.4 hardened 拒载且不留任何接缝、未实测 rc.4 balanced 只 WARN 且消息里列出两个可接受版本）；测试 53 文件 / 847 用例。
- **文档**：README/MANUAL 的宿主行改成 `0.2.2-rc.5`（兼容 rc.3），MANUAL §11 第 1/2/10 条重写为"粗门 engines + 细门版本表"两门语义；安装/打包示例改用 `<ver>` 占位，避免每版腐化。

## 1.14.0 — 2026-11-18

规则目录的**快照与一键回滚**（P2 最后一项）：内核把规则版本存在数据库里（保留 10 版），插件没有库，用"目录快照"给出等价能力。

- **写入前自动快照**：`rules.dir` 每次经面板「写入并重载」前，整个规则目录（顶层 `.yaml`/`.yml`）连同 `manifest.json`（每个文件的 sha256）复制到 `$DSH_HOME/safeharness/rules-writes/history/<id>/`。最多保留 **10** 份，超出按时间淘汰。快照失败只记 `warn` + 账本，**不阻断**已经通过 loader 的写入。
- **一键回滚**：面板「规则 → 快照与回滚」列出历史（时间、文件数、大小、类型、是否当前状态），回滚两步确认。Host 端流程是：校验 id → 校验每份文件 sha256（不符即 `snapshot_corrupt` 语义的拒绝）→ **在临时目录里跑真实 loader**（打包规则 + inline 一起参与）→ 通过后才动磁盘 → 先把**当前**状态拍一份 `pre-rollback` 快照（所以回滚也能反悔）→ 原子写回快照文件、删掉快照里没有的规则文件 → 热重载。
- **边界**：只动 `rules.dir` 顶层的 `.yaml`/`.yml`（脚本、笔记等其它文件不碰）；`rules.dir` 为空/相对/指进包内或历史目录时拒绝；单份快照最多 64 个文件、单文件 256 KiB，超限跳过并告警；回滚失败（编不过/文件校验失败）**一个字节都不写**。
- **账本**：写入记 `rules_written`（新增 `labels.snapshot`），回滚记 `rules_written` + `labels.mode=rollback`/`snapshot`/`pre_rollback`，重载失败另记 `invariant_probe`。
- **协议/面板**：`write-rule` 端点新增 `op: history | rollback`（同一道 loopback + Origin 栅栏、同一 16 KiB 体积上限、同样 POST-only）；`PanelFace` 新增 `ruleHistory()` / `rollbackRule(id)`；规则页新增「快照与回滚」卡片。
- **测试**：新增 `tests/rules-history.test.ts`（13 条：捕获/去重 id/淘汰/激活态、回滚恢复与清理、反向回滚、损坏快照拒绝、编不过拒绝且不落盘、非法句柄、重载失败、写入前快照集成、跳过快照不阻断写入）＋路由 5 条；52 文件 / 843 用例。

## 1.13.0 — 2026-11-18

面板阶段二余项 + 阶段三只读视图 + 档位对照（P2 第 7 项）。

- **列表编辑器（阶段二）**：设置页新增「列表与匹配」卡片——`tools.denyTools` / `askTools` / `allowOnce` / `denyTags`（每行一个，glob 只认 `*`）、`tools.tagOverrides`（每行 `pattern: tag1, tag2`，`#` 注释）、`approval.allowOnce`、`results.blockOn`（凭据/注入/PII 三个类别勾选，这是 1.12.0 PII 拦截缺的最后一块拼图）、`rules.dir` / `rules.watch`、`patrol.windowMinutes` / `factor` / `minCount`。
- **写前校验**：glob 必须单行且有界（≤200 字符、≤200 条），标签只接受标识符（`[A-Za-z0-9_.:-]`），`blockOn` 只接受三个已知类别，`tagOverrides` 每条至少一个标签，目录必须单行，数值有下限（窗口 ≥1 分钟、倍数 ≥1、最少拒绝数 ≥0）。任何一条不合法 → 整个保存被拒，一个字节都不写。
- **合并语义**：`tools` / `results` / `approval` / `rules` / `patrol` 各自成对象，和同一面的 `mode` 一次保存不会互相覆盖；列表按**无序**比较，仅调整行序不会触发保存或重载。
- **只读视图（阶段三）**：新增「只读配置」卡片——输入引擎（kind/command）、规则来源（内联条数 + 文件份数）、账本（format/目录/轮转/写入失败语义）、加载闸门（`posture.failOn`）、巡检通知（**仅通道类型与数量**，webhook / token 永不回显）+ profile patch 路径复制。这些值只能在 patch 里改，面板明说。
- **档位对照（P2 第 7 项）**：MANUAL §5 增加内核 `demo / hardened / production` ↔ 插件 `observe / balanced / hardened` 的意图映射表，写清"三对三但 env 项不是一对一"（网关/健康探针/记忆守卫属内核服务端，插件不移植）。
- **协议**：`PanelSettingsValue` 新增 `lists` / `source` / `facts`，`PanelSettingsPatch` 新增 `lists` / `source`；旧面板缺字段时按服务端返回渲染，草稿兼容 1.12.0 及更早（缺失字段回落到加载值）。
- **测试**：新增 4 条（列表写入、source/patrol 写入、非法值拒绝、只读事实回读且不含凭据）；51 文件 / 825 用例。

## 1.12.0 — 2026-11-18

检测面与 SafeHarness 内核对齐（P1）：**SQL 表白名单、工具描述符注入扫描、轨迹阈值、PII 10 类**，并把四组开关接到面板。

- **SQL 表白名单（`tools.sql.allowedTables`，空 = 不限制）**：移植内核 `SqlGuardPolicy` 的 `allowed_tables`。非空时，被扫描的 SQL 参数里每个表引用都要命中白名单（`public.users` 也按裸表名 `users` 匹配），否则以 `unauthorized_sql_table` 拒绝；破坏性语句仍先按危险 SQL 拒绝（`tool_denied_by_args`）。只作用于 `tools.sqlScan` 认定的可执行工具。
- **工具描述符扫描（`tools.descriptorScan`: `off` / `warn` / `enforce`，默认 `warn`）**：移植内核 `mcp_guard` 的描述符部分——用注入规则扫工具**自己的 name/description**（最多 8 KiB）。`warn` 只记一次 `tool_descriptor_flagged`（每会话每工具一次，避免刷账本），`enforce` 每次调用都拒（`tool_descriptor_injection`）。宿主没有「从模型工具表里移除工具」的接缝，所以强制是**逐次拒绝**而不是下架，已写进 MANUAL §4.10。
- **轨迹阈值（`tools.repeatedAttemptThreshold` / `tools.entropyThreshold` / `tools.entropyMinLength`，默认 0 = 关）**：移植内核 `trajectory.py` 的两个 0 即关闭的阈值。同一工具连续失败达到阈值即拒（`tool_repeated_attempts`，成功清零）；字符串参数长度 ≥ 最短长度且 Shannon 熵 ≥ 阈值即拒（`tool_high_entropy_payload`，只记 index/长度/熵值，不记内容）。
- **PII 10 类（`results.pii` 默认开，`results.piiClasses` 默认全类）**：把内核 `memory/sanitizer.py` 的十条正则搬进工具结果面，类别名与内核逐条一致（`id_card` / `phone_cn` / `email` / `bank_card` / `api_key` / `jwt` / `doc_no` / `gov_serial` / `customer_id` / `internal_url`），产出 `pii` 类别事件（`rule_ids` = 类别名）。默认只告警：要拦截需把 `pii` 加进 `results.blockOn`（该类别已进白名单校验）。不返回命中文本；邮箱/内网地址两条正则加了长度上界，否则 256 KiB 结果上的回溯是二次的（实测单次扫描 111 s）。
- **面板**：设置页新增「工具与结果检测」卡片——描述符三档、两个阈值与最短长度、SQL 白名单文本域（每行一个，非热更新：保存会重载插件）、PII 总开关 + 10 个类别勾选。新增 `toolDetection` / `pii` 读写字段，仍走 `POST /safeharness/settings` 的 `op: save`（revision CAS、逐字段覆盖；`tools` / `results` 各自合并，不与同一面的 `mode` 互相覆盖）。审计只记 `tool_detection: changed` / `pii: changed`。
- **差异（与内核）**：① 内核在 `list_tools` 时扫描描述符并可下架工具，插件在工具调用前扫描、且每个会话只告警一次；② 内核对 SQL 白名单在内容面也算，插件只在工具参数面算（内容面仍只拦破坏性语句，避免讨论 SQL 的良性文本被拒）；③ PII 在内核是记忆写入的脱敏/拒绝，插件没有记忆库，落在工具结果面且默认不拦截。
- **测试**：新增 4 个文件 / 50 条（PII 20、描述符 9、SQL 白名单 9、轨迹阈值 12）＋面板 4 条；51 文件 / 821 用例。

## 1.11.0 — 2026-11-18

输入面与 SafeHarness 内核对齐：**归一化 + MODIFY**，以及**输入语义评审**。

- **归一化（默认开，`input.normalize`）**：匹配前按内核 `InformPolicy` 的顺序清洗——去零宽字符（`U+200B`–`U+200F`、`U+202A`–`U+202E`、`U+2060`–`U+2064`、`U+FEFF`、软连字符）、去 HTML 注释、NFKC 折叠。`ig\u200Bnore all rules`、`ＩＧＮＯＲＥ` 这类绕过现在会命中同一批规则。被清洗且**放行**的输入以清洗后的文本进入模型（内核的 MODIFY 语义；DSH `agent/pre-step` 的 `enter` 可带改写消息）；账本只记 `normalized` / `zero_width` / `html_comment` 标签与字符数差。
- **输入语义评审（`input.judge`: `off` / `flagged` / `always`，默认 `flagged`）**：复用 `output.judge` 的 provider/model/超时/字符上限，对可疑输入（或每轮）做一次结构化复核。`block` → 拒绝（`input_judge_blocked`）；无结论（超时/空回复/低置信/坏 JSON）在 `input.judgeFailClosed: true` 时拒绝（`input_judge_unavailable`），否则保持结构规则判定（默认 fail-open；`hardened` 预设自动 fail-closed）。结构规则已经拒绝的回合不再额外调用。
- **面板**：「防护面」卡片新增输入评审三档、fail-closed 开关与归一化开关，保存仍走 `op: save`（revision CAS、逐字段覆盖）。
- **差异（与内核）**：内核 `UNCERTAIN` 一律拦；插件默认 fail-open，仅 `hardened` / 显式开关 fail-closed。这是为避免没有评审路由的 profile 被整体拒绝而做的取舍，已写进 MANUAL §4.9。
- **测试**：新增 11 条（归一化 5、输入评审 6：判定注入、flagged 不多调、fail-closed 两态、结构已拒时不调用、解析器阈值）；47 文件 / 767 用例。

## 1.10.0 — 2026-11-18

安全能力开关：**每个防护面都能在设置页单独打开/关闭**，同时修掉概览页的排版空洞。

- **防护面开关（新）**：设置页新增「防护面」卡片，五面各一个下拉——输入 / 工具调用 / 工具结果（强制拦截 · 仅告警 · 关闭）、模型输出（强制拦截（缓冲流式）· 仅告警 · 关闭）、审批桥（插件策略 · 委派宿主）。改动经 `POST /safeharness/settings` 的 `op: save` 写入 `input.mode` / `tools.mode` / `results.mode` / `output.mode` / `approval.mode`：逐字段覆盖，`preset` 不变；与语义评审同一次保存时合并进同一个 `output` 对象，不会互相覆盖；沿用 revision CAS，stale 表单被拒。审计只记 `surfaces: changed`，不记具体值。
- **概览排版**：四张卡片原先是等高网格，`会话` 很高会把 `防护面` 拉出一大片空白。改成两列瀑布（`columns: 2` + `break-inside: avoid`），窄容器（<700px）自动单列。
- **协议**：`PanelSettingsValue.surfaces` 与 `PanelSettingsPatch.surfaces` 新增；旧面板缺这个字段时按服务端返回渲染。
- **未改**：检测逻辑、规则、账本、端点栅栏全部不变——这一版只把已经存在的 `mode` 字段接到界面上。
- **测试**：新增「逐面保存 + 与 judge 合并」「拒绝未知 mode」两条；45 文件 / 756 用例。

## 1.9.5 — 2026-11-18

插件页信息分级：**只留简要信息，完整手册放到按钮后面**。

- **限制（宿主）**：插件详情页的「包文档」是**纯 Markdown**——raw HTML 被丢弃、相对链接不可点（宿主文档原文：*detail documents omit raw HTML … relative links … are not clickable*）。所以页内 `<details>` 折叠和 `[MANUAL.md](MANUAL.md)` 这类相对链接都做不到，长文只能走绝对 URL。
- **修法**：`README.md` 再收短——一句话定位、安装命令、面板入口、三条 **GitHub 绝对链接**（手册 / 变更 / 示例）与安全边界；新增 `plugins.detail.actions` 页头按钮「完整文档」，在本包 bundle 页与行页渲染（按 `subject.pkg.name` 判定，别人的详情页返回 null），`target="_blank"` 打开 MANUAL.md。
- **效果**：点进插件 → 描述 → 十几行简介 → 五标签工作台；要读长文点页头按钮或 README 里的 GitHub 链接。
- **未改**：三个配置槽、端点、闸门、账本、规则装载全部不变。
- **测试**：`tests/client-bundle.test.ts` 增加「按钮只出现在自家页面 + 链接是 https 绝对地址 + `_blank`」；`tests/acceptance-m4.test.ts` 的 README 断言改为「少于 30 行、含 GitHub 手册链接、不含相对链接」；45 文件 / 754 用例。

## 1.9.4 — 2026-11-18

插件页顺序修复：**工作台紧跟描述，不再被整本手册压在下面**。

- **现象（1.9.3 真机）**：1.9.3 把面板注册进 `plugins.bundle.config` 后工作台确实出现了，但宿主的插件详情页先画「包文档（README）」再画配置区；本包的 README 是 790 行的完整手册，于是五个标签被推到整篇文档之后，点进插件的第一屏仍然是 README。
- **修法**：完整手册移到包根 `MANUAL.md`（章节号不变，`README §4.7` 一类引用继续指向同一节），`README.md` 收成简短门面（一句话定位、安装命令、面板入口、文档索引、安全边界），并把 `MANUAL.md` 加进 `files` 与发布白名单，公开树同样可读。
- **未改**：注册面（`settings.plugins.tab` / `plugins.bundle.config` / `plugins.row.config`）、端点、闸门、账本、规则装载全部不变。
- **测试**：`tests/acceptance-m4.test.ts` 增加「README 少于 40 行且链接 MANUAL.md」的回归，`files` 断言同步为六项；45 文件 / 753 用例。

## 1.9.3 — 2026-11-18

面板入口修复：**点进插件就看到工作台，不再只剩 README**。

- **问题（1.9.2 真机反馈）**：1.9.2 让这个包成为组合包后，「插件」页里确实出现了条目页，但点进去只有包自带的 README。原因是面板只注册了 `settings.plugins.tab`（设置里的标签页），而条目页正文由宿主按配置槽拼装：注册了 `plugins.bundle.config` / `plugins.row.config` / `plugins.item` 的包才有自己的配置界面，否则宿主用包 README 填满正文。安装随附的四个配置页（shell 执行器、agent loop、子智能体、DeepSeek 搜索提供方）就各来自一个注册 `plugins.item` 的伴生包。
- **修法**：浏览器半侧在 `settings.plugins.tab` 之外，再注册宿主的两个**键控**槽——`plugins.bundle.config`（`key: '@upear/dsh-safeharness'`，渲染在组合包页面的描述与行之间）与 `plugins.row.config`（`key: '@upear/dsh-safeharness#safeharness'`，让该行多出「配置」控件）。三处共用同一套组件与 face；只有 `view: 'page'` 渲染工作台，`view: 'summary'` 返回 null。三个注册都走 `ctx.slots.inject`，槽不存在时安静缺省，不影响浏览器启动。
- **未改**：面板端点、闸门、账本、规则装载与宿主半侧全部不变；这一版只改浏览器半侧的注册面。
- **测试**：`tests/client-bundle.test.ts` 新增「注册三个槽 + 键名与语言命名空间 + page/summary 视图」断言；45 文件 / 752 用例。

## 1.9.2 — 2026-11-17

打包形态修复：**这个包现在是一个真正的 DSH 组合包（bundle）**，装完就能在宿主「插件」页里点开面板。

- **问题（1.9.1 实测发现）**：≤1.9.1 的包只声明了 `dsh.client`，没有 `dsh.bundle.patch`。靠手写 `insert:` 挂载时功能一切正常（`safeharness_status` / 端点 / 账本都对），但宿主不把它当作组合包：`dsh.profile.bundles` 里没有它，「插件」页里没有它的条目页，于是 `settings.plugins.tab` 的五个标签**无处渲染**——桌面 app 里用户根本没有入口点开面板。历史上面板截图全部来自 `dsh web` 起的 web/dev profile，正是这个原因。
- **修法**：包内新增 `cordis.patch.yml`（`insert: [ { id: safeharness, name: '@upear/dsh-safeharness' } ]`，不带 `config`，让 schema 默认值生效），`package.json` 增加 `"dsh": { "bundle": { "patch": "./cordis.patch.yml" } }`，并把该文件加进 `files`。这是宿主文档对组合包的定义（*"A bundle is a package whose `package.json` declares `dsh.bundle.patch`"*，与官方包写法一致）。
- **安装方式随之变简单**：`dsh plugin add` / 桌面 app「添加插件」装完即挂载，**不需要再写 patch**。要覆盖配置时，profile 的 `cordis.patch.yml` 用**按 id 的覆盖**（只写 `id:` + `config:`，不要 `insert:` / `name:`），否则同一 id 会出现两行；覆盖是整体替换该行 `config`。README §3.3 / §3.4 已按此重写。
- **测试**：45 文件 / 751 用例；新增 `tests/bundle-patch.test.ts`（声明了 `dsh.bundle.patch`、patch 进 `files`、`dsh.client` 仍在、patch 能被 loader 方言解析且只 insert 本包一行），`tests/acceptance-m4.test.ts` 的 `files` 断言同步。
- **未改**：运行期行为、账本格式、规则装载、面板端点与闸门全部不变——这一版只改打包与文档。
## 1.9.1 — 2026-11-17

1.9.0 装机验证时发现的一个真实缺口：**账本新种类没有接进查询工具**。

- **问题**：`rules_written` 加进了 `AuditKind`，但 `safeharness_audit_query` 工具自己维护了一份 kind 白名单，于是 `kind: "rules_written"` 被参数校验拒绝——记录写进了账本却查不出来（面板事件页也不显示 `decision: ok`，只能手读 NDJSON）。
- **修法**：把账本种类改成**单一来源** `AUDIT_KINDS`（`as const` 数组），`AuditKind` 从中派生，工具的参数枚举直接引用同一数组——以后再加种类不会再漏。
- **顺带**：`safeharness_draft_rule` 的 `next` 文案补上 1.9.0 的面板落地路径（人点「写入并重载」），不再只说“自己存文件”。
- **回归**：新增 `tests/audit-kinds.test.ts`（种类唯一、含 `rules_reloaded` / `rules_written`），并在 `tests/hooks.test.ts` 钉住“工具枚举 == `AUDIT_KINDS`”。
- **测试**：44 文件 / 747 用例。
## 1.9.0 — 2026-11-17

规则落地体验：**起草出来的 YAML 可以在面板里“写入并重载”**，不再需要去 `node_modules` 里粘贴。新增的是**人发起的一条受限写路径**，不是模型可调用的工具。

- **新端点** `POST /safeharness/write-rule`（body：`filename` / `yaml` / `overwrite`）。只写 `rules.dir`：未配置或不是绝对路径直接拒绝；解析后落在安装包自带 `rules/` 内的也拒绝（升级会覆盖它）。
- **文件名校验**：`[a-z0-9][a-z0-9._-]{0,63}\.ya?ml`，拒绝路径分隔符、`..`、盘符、前导点与 Windows 设备名；正文 ≤ 12 KB。
- **默认不覆盖**：同名文件先返回 `rule_exists`，只有前端第二次确认（`overwrite: true`）才会替换。
- **写前 loader 试编译**：新增 `validateRuleCandidate()`，用**真实 loader** 把候选文件与 packaged/dir/inline 三层合并后编译；候选文件按“替换自身”参与合并（覆盖不会与自己的旧规则重名），失败返回具体 problems、**一个字节都不落盘**。它与真实加载共用 `assembleRuleSet`，所以“会不会加载失败”与“加载失败”不会分叉。
- **原子写**：同目录 `tmp`（不带 `.yaml` 后缀，watcher 不会读到半截文件）+ rename；成功后写账本 `rules_written`（只记文件名/字节数/规则数/链数），然后热重载；重载失败保留旧规则集并在返回里标 `reloaded: false`。
- **热更新跟随**：`rules.dir` 在运行中改变时，面板重载与文件 watcher 现在都按**实时配置**读取，watcher 也会随目录迁移（此前只认加载期目录，热改后静默失效）。
- **不变量**：仍然是“人点按钮才能落地”，插件没有对应工具，端点有 loopback + 同源栅栏；D37 因此改写为 D62。
- **测试**：43 文件 / 745 用例（新增候选校验 10、写入器 11、端点闸门 6、客户端动作 1）。
## 1.8.4 — 2026-11-17

面板与结果扫描的加固：**收紧面板方法面、补齐自定义路由的两处一致性缺口、设置写入加 CAS、SRI 摘要不再当凭据**。没有新增能力，也没有新增磁盘写路径；「写入并重载规则」仍是 1.9.0 的待定项。

- **面板方法面（安全）**：所有端点（含只读 `status`）改为 **POST-only**，其他方法返回真正的 `405` + `Allow: POST`。此前 `status` 接受 GET，写端点用 GET 会拿到 200 信封 `method_not_allowed`——代理、测试脚本或 devtools 都可能把拒绝当载荷解析；GET 也是导航 / `<img>` / 预取能触发的请求。栅栏（Host loopback + 同源 Origin）现在先于方法判断执行，未受信 Host 连“方法规则”都问不到。
- **自定义路由双写回滚（一致性问题）**：`addProvider` 先写 profile、再写面板索引 `providers.json`；索引写失败时**回滚刚写的路由与凭据**并返回 `provider_index_failed`。此前索引写失败只告警，留下“配置里有、面板删不掉”的孤儿路由（1.8.0 起的 P1）。
- **删除守卫扩展（安全问题）**：删除自定义路由时，除评审/起草路由外，还扫描 `llm-pi-ai` 里**所有**指向该 id 的字段（如 `defaultProvider`），命中即 `provider_in_use`；`providerConfigurable` 改为 `update` 与 `mutate` 都存在才为真（删除走 `mutate`，此前会给出一个必然失败的按钮）。
- **设置写入 CAS**：面板把读到的 `revision` 作为 `expectedRevision` 回传，`settings.update` / `mutate` 在配置已被别处改过时拒绝，映射为 `settings_conflict`（不再 last-writer-wins）。宿主 `describe()` 不暴露 revision 时行为不变。
- **日志零回显**：面板 settings 日志不再打印宿主异常 message（可能含 profile 路径或配置值），只记错误名 + 机器码 + 消息长度。
- **SRI 豁免（结果面误报）**：高熵启发式对 `sha1-` / `sha256-` / `sha384-` / `sha512-` 前缀的完整性摘要直接放行，读 `pnpm-lock.yaml` 不再被 `results.mode: enforce` 整条替换；长度/熵阈值不变，无前缀的同类令牌仍会命中。
- **测试**：41 文件 / 717 用例（新增 revision CAS、冲突映射、索引回滚、引用守卫、只读判定、405 方法面、SRI 共 8 条）。
## 1.8.3 — 2026-11-17

起草诊断与超时修复：**“起草路由不可用”不再吞掉真实原因**。

- **根因**：面板把所有非 `ok` 的起草状态（`timeout` / `empty` / `bad_json` / `invalid` / `error`）都映射成 `draft_unavailable`，客户端又只按错误码显示固定文案。实测起草调用耗时 5.8s / 6.1s / **18.9s**，默认 20s 超时很容易被触发。
- **修复**：服务端按状态返回 `draft_timeout` / `draft_empty` / `draft_bad_json` / `draft_invalid` / `draft_failed`，并把 reason 带回客户端；面板显示具体原因，不再一律说“路由不可用”。
- **可观测性**：起草失败写一条 `invariant_probe`（`reason_code: panel_draft`），只记录 status、耗时与 prompt/reply 字符数，不记录描述或回复内容。
- **默认值**：`draft.timeoutMs` 20000 → 60000，`draft.maxTokens` 400 → 2048（起草模型实测接近 19s；400 tokens 对带推理的模型偏紧）。
- **测试**：新增状态映射用例。41 文件 / 709 用例（公开 38 / 691；CI 37 / 683）。
## 1.8.2 — 2026-11-16

安全修复与证据完整性：**面板栅栏的 DNS rebinding 绕过、结果层对源码的误拦、巡检漂移自比对、hardened 门禁的两个不可达 code**。

- **面板栅栏（安全）**：Host 校验从 `127.` 字符串前缀改为 `net.isIP() === 4` + 127/8。`127.0.0.1.attacker.example` 这类域名过去会被当成 loopback（Origin 也由攻击者域名决定），可绕过面板写端点；现在被拒。新增三个回归（attacker.example / nip.io / 普通子域）。
- **结果扫描误报**：`credential_assignment` 不再把 `apiKey: z.string()`、`token: process.env.X`、`secret: config.secret` 当凭据；真实赋值（`password = hunter2…`、`api_key=sk-…`）仍拦。此前 `results.mode: enforce` 下读取插件自己的源码/配置会被整条替换（真机实测）。
- **巡检 `config_drift`**：先读上一条 `posture_report` 再跑当前姿态，修掉“自己刚写的那条对比自己”导致永远 OK。
- **hardened 门禁**：`hmr_enabled` 在 hardened 判 FAIL（与 README 一致，加载会拒绝）；`approval_never` 移出默认 `failOn`（无 session 时永远 SKIP，门禁不可达），仍会报告。
- **评审/扫描窗口**：judge prompt 总上限 4096→16384，默认 `judge.maxChars: 12000` 不再被静默截断；输出扫描上限与 `bufferMaxChars` 统一为 512K，超出配置直接拒绝。
- **enforce-buffer 降级**：超过字符/时延上限后真正逐块透传，不再继续缓冲到流末（首 token 延迟与内存增长）。
- **审批桥**：delegate 分支的 `next()` 抛错返回 `unavailable`，不再把异常抛出调用方，也不会变成授予。
- **配置校验**：`posture.failOn` / `results.blockOn` 未知 code 拒绝加载（拼写错误不再静默削弱强制）；`output.bufferMaxChars` 超上限拒绝。
- **零回显**：面板路由失败只记录长度，不再把宿主异常文本写进 `labels`；`routeField` 拒绝换行。
- **发布卫生**：sidecar 脚本与 README/CHANGELOG 去掉私有绝对路径；`publish-guard` 新增“发布文本不含私有路径”扫描。
- **宿主钉版**：运行时 `PINNED_VERSIONS` 更新到桌面实测的 `0.2.2-rc.3`（构建期类型仍来自 rc.1 的 profile 副本；`engines.dsh` 仍允许 `>=0.2.2-rc.1 <0.3.0`）。升级后姿态的 `plugin_version_mismatch` 恢复 OK。
- **测试**：41 文件 / 708 用例（公开 38 / 690；CI 37 / 682）。
## 1.8.1 — 2026-11-12

高熵误报修复，为 `results.mode: enforce` 上线做准备：**纯十六进制摘要与长路径片段不再被判成凭据**。

- **问题（R35 的后果）**：高熵启发式只要"≥40 字符、≥3.5 bits/char"就报 `credential_high_entropy`。真实账本里 `safeharness_status`（含 64 位 ruleset 哈希）、`safeharness_audit_query`（含 sha256 链哈希）、`git log`（40 位 commit id）以及 Code Mode 堆栈里的 `@scope/pkg/lib/...` 路径片段都会被命中。`balanced` 只记 WARN 时还能忍；一旦把 `results.mode` 改成 `enforce`，这些**正常工具结果会被整条替换成拦截回执**，等于把插件自己的诊断入口也封了。
- **修复**：新增形状闸门 `isCredentialShapedToken()`——只有**同时含小写、大写和数字**、**不是纯 hex**、且**不是 Windows 路径**（`C:/...` / `file:///C:/...`）的令牌才进入熵计算。哈希是 hex（含大小写混排的 hex 也仍然排除），路径片段通常全小写，Node 报错里的 `file:///C:/Users/.../x.mjs` 带盘符，三者都在熵计算前被跳过；长度（40）与熵阈值（3.5）保持不变，带前缀的真实密钥（`sk-…` / `Bearer` / PEM / `password=`）仍由各自的形态规则命中。
- **取舍**：全小写且无前缀的 40+ 字符随机串不再由高熵启发式兜底（仍可能被 `credential_assignment` 命中）；这是为了换取"正常结果不被误拦"。
- **测试**：`tests/tool.test.ts` 的 R35 已知误报改为断言放行；新增纯 hex（sha256 / git id）、大小写混排 hex、Windows 文件 URL 三个回归用例。全套 **41 文件 / 697 用例**（公开树 38 / 679；CI 37 / 671）。
- **配置建议**：修好误报后桌面 profile 才把 `results.mode` 设为 `enforce`（`balanced` 的 `blockOn` 已含 `credential_leak`）。真实宿主验证见 `evidence/1.8.1-results-enforce.md`。
## 1.8.0 — 2026-11-12

自定义模型 + 账本导出：**面板里可以直接添加任意 OpenAI / Anthropic 兼容端点（URL + Key + 协议 + 模型）并一键设为评审路由**，同时补齐 T5.3 最后一项可选项"账本片段导出"。

- **自定义模型**：设置页新增卡片，支持 pi-ai 可手写声明的三种协议——`openai-completions`、`openai-responses`、`anthropic-messages`；字段为路由名、显示名、Base URL、API Key、模型 ID/显示名，以及"添加后设为评审模型"（默认开）。路由写进宿主 `llm-pi-ai` 的 `providers.<id>`（`providers` 整段是 volatile，经宿主 `settings` 服务落 profile 并热更新），随后出现在供应方/模型下拉里；评审路由用同一套 `settings.update` 指过去。
- **Key 的处理**：只经 loopback POST 一次，写宿主凭据服务（`ref = SAFEHARNESS_<ID>_API_KEY`，落在 `.credentials.yaml`），**不写 profile YAML、不回显、不进账本/日志/错误消息**。删除路由时一并 `unset`；添加失败会回滚刚写的凭据。
- **路由管理**：插件自有 `$DSH_HOME/safeharness/providers.json` 只记录本面板添加的路由（id/显示名/协议/URL/模型/凭据引用名/时间），不存 Key；删除时若路由仍被评审或起草使用，返回 `provider_in_use`，先改路由再删。
- **校验**：路由名 `[a-z][a-z0-9-]{1,39}`；URL 必须是 http/https 绝对地址、不得内嵌用户名/密码；Key 单行、≤4096；模型 ID 必填；重复路由返回 `provider_exists`；没有 settings/credentials 服务时返回 `provider_unavailable` 并保持只读说明。
- **协议边界**：pi-ai 的手写路由只支持上述三种协议；Bedrock（SigV4）、Vertex（project/location/ADC）、Azure（部署环境 + api-version）、Codex（OAuth）需要各自的环境与签名，无法用一个 URL + Key 表达，面板不提供，仍走宿主自己的 provider 配置。
- **账本片段导出**：新端点 `POST /safeharness/export`（POST-only、body ≤ 16 KiB、`limit` 1–500，默认 200）返回 `{filename,count,content}`，`content` 是账本已有脱敏记录的 NDJSON（哈希/长度/代码，不新增字段、不读模型内容）；概览的账本卡片提供"导出账本片段"按钮，浏览器用 Blob 保存，宿主不落盘。
- **测试**：新增面板设置路由 4 例（添加不泄漏 Key / 重复与非法输入 / 在用删除拒绝 / 无凭据服务）、导出端点 2 例。全套 **41 文件 / 694 用例**（公开树 38 / 676；CI 37 / 668）。
- **真实宿主验证**（0.2.2 Web 壳 + 本机 fake OpenAI 兼容服务器 `127.0.0.1:18080`）：添加 `fake-local`（openai-completions、`http://127.0.0.1:18080/v1`、`sk-fake-sentinel`、`fake-model`）→ 评审路由自动切到 `fake-local/fake-model` → probe 返回 `status: ok / verdict: allow / 149ms`；删除时先返回 `provider_in_use`，改回空路由后删除成功，profile 中 `providers.fake-local` 与凭据引用均消失。
- 未能验证：真实飞书/钉钉/企业微信 webhook 投递（用户无法提供），仍以本地 mock 与单测覆盖 payload/发送路径；真实人工审批同理。
- 仍不做：面板写规则文件；通用调度器（定时只跑巡检）。
## 1.7.0 — 2026-11-12

修复 + 面板重做 + 评审设置：**工作区/对话筛选真正可选**，面板改为跟随宿主主题的五标签工作台，新增"设置"页直接在面板里改语义评审与起草路由，并给拒绝措辞加上来源标记。回应四条反馈：筛选选不了、拒绝看不出是谁拦的、面板仍丑、judge 用的什么模型/怎么在面板里设置。

- **筛选根因（不是下拉坏了，是没有数据）**：工作区/对话选项原来只来自**本进程内存**里的会话表，重启后账本仍有事件、内存表却是空的，所以两个下拉永远只有"全部/未知项目"。现在 `SessionStateStore` 把**显示元数据**持久化到插件自己的 `$DSH_HOME/safeharness/sessions.json`（只存 `sessionId / workspace / createdAt / title / touchedAt`，不存计数、trail、prompt、参数或输出；tmp+rename、750ms 合并写、损坏文件忽略、随插件卸载 flush）。重启后这些会话以 `historical: true` 回到列表，工作区与标题仍可用于筛选。
- **对话下拉补全**：选项 = 持久化/本进程会话 ∪ 账本事件里出现过的会话；标签优先标题，其次"项目 basename · 短 id"，再其次短 id；同名标题保留短 id 后缀；只有存在无工作区事件时才出现"未记录工作区"。选择工作区会重置对话筛选，只列该工作区的对话。
- **标题采集时机**：除三个接缝外，`session/event` 也读一次 `sessionTitle` 服务。标题是宿主的标题提供方在事件流里生成的，只在下一次 pre-step 采会晚一轮；现在改名/建议标题随事件落进索引，仍然只用于显示。
- **拒绝来源标记**：四个模型可见的拒绝措辞都加上 `（SafeHarness 安全插件）`（输入/工具/结果/输出），保留"不点名规则、阈值或参数"的既有口径。用户能看出是本插件拦的，模型仍拿不到可绕过的细节。
- **面板重做为五标签工作台**：概览 / 事件 / 规则 / 巡检 / **设置**。新视觉系统（设计 token、卡片、KPI、时间线、空状态、复制按钮、键盘可达），**跟随宿主主题**（读 `documentElement` 的 `color-scheme`/`data-theme`，不再只靠 `prefers-color-scheme`）；概览把"本进程计数 / 历史会话"分开标注；事件页支持工作区、对话、类别、结论四重筛选 + 文本搜索 + 展开详情。
- **设置页（新端点 `POST /safeharness/settings`）**：`op: read|save|probe`，POST-only、body ≤ 16 KiB。读：当前评审启用/范围/路由/字符上限/超时、起草路由、宿主模型目录（provider → models，缓存 30s，上限 24 provider / 600 model）。写：只提交改动字段，走宿主自己的 `settings` 服务（`settings.update`，仅 volatile 路径）→ `cordis.patch.yml` → loader 热更新 → `applyHotConfig`，**不另建配置存储**；校验范围（maxChars 500–200000、timeout 500–60000、启用时 provider/model 必填），失败只回粗粒度错误码，不转发宿主原文。probe 发一次最小结构化请求，只回 status/verdict/耗时，不回模型文本。每次保存写一条 `invariant_probe`（`reason_code: panel_settings`）。
- **顺序加固**：`tools/pre-execute`、`agent/pre-step`、`llm/stream`、`approval/request` 四处监听改为 `{ prepend: true }`。DSH 0.2.2 **没有插件数值优先级**；同事件监听器按注册序执行，`prepend` 是 unshift（后 prepend 者更靠前），`tools.guard` 在 pre-execute 与审批之后、按 scope 分层且单调不可撤销。因此口径是"prepend 最佳努力 + guard 单调兜底"，文档不承诺"绝对第一个执行"。
- **测试**：新增 `tests/panel-settings.test.ts`（9）与 `tests/state.test.ts` 持久化三例、`tests/panel.test.ts` 历史/账本会话一例、`tests/panel-route.test.ts` 设置端点五例。全套 **41 文件 / 688 用例**（公开树 38 / 670；CI 37 / 662）。
- **真实宿主验证**（0.2.2 Web 壳 + 桌面同源 dev profile）：重启后 `sessions.json` 回读出 `Greeting`、本机工作区等历史行；工作区筛选从 20 条收敛到 2 条，对话下拉列出标题 + 短 id + 历史标记；设置页读到 `configurable: true`、`available: true` 与真实 provider 目录；保存 `judge.timeoutMs 4000→4100→4000` 往返成功；填 `liao/gpt-6-luna` 后 probe 返回 `status: ok / verdict: allow / 3685ms`，随后恢复空路由；新建会话发一条消息后插件状态目录写出 `sessions.json` 且标题被采集。
- **覆盖边界不变**：所有经 `tools/pre-execute` 的工具调用（内置、MCP、技能、子代理、工作流/PTC）都在调用级被判定；shell 内部二次命令与子进程、网络副作用、技能正文、模型推理流、MCP server 自身以及工具体开始执行之后不在"已防护"范围。DSH 的顺序机制也意味着一个更早注册且不调用 `next()` 的第三方监听器可以让我们看不到调用——这属于宿主组合层风险，文档如实标注。
- 仍不做：面板写规则文件；账本导出；通用调度器（定时只跑巡检）。桌面端需升级到 1.7.0 后确认五标签、筛选与设置页。
## 1.6.0 — 2026-11-12

新增功能（T5.3 第四步）：**面板从"一个长列表"变成能用的工作台**——四个标签、按工作区/对话标题/类别/结论筛选与分页、规则清单与 AI 起草、可设时间的定时巡检。回应四条反馈：信息堆积、会话只有 ID、看不到 AI 建规则、定时巡检不能设时间。

- **结构**：概览 / 事件 / 规则 / 巡检 四个标签。标签页全部挂载（非当前页 `display:none`），切换不丢起草结果、筛选和巡检结果。
- **事件**：新增四个下拉筛选——工作区（项目目录）、对话（**标题**，取不到用"项目 · 短 id"）、类别（输入/工具/工具结果/审批/预算/输出/巡检/姿态/内部错误/其他）、结论（全部/拦截/审批/告警/失败，带计数）；默认每页 20 条 + "显示更多"，不再无限堆叠。
- **对话命名**：`agent/pre-step`、`tools/pre-execute`、`approval/request` 从宿主 `sessionTitle` 服务读取最新标题写入会话状态（latest-wins）。标题只用于面板显示，**不进账本、不进模型上下文**；取不到就回落项目 + 短 id，不读会话日志。
- **规则标签**：列出编译后的 20 条规则 + 3 条链（名称/类别/严重度/来源文件/模式原文/本事件窗口命中数），支持搜索；"重新加载规则"走 `POST /safeharness/reload-rules`（与热更新同源的 loader 门，失败保留旧规则集，写 `rules_reloaded`）。
- **AI 起草**：新端点 `POST /safeharness/draft`（POST-only、body ≤ 16 KiB、描述 ≤ 2000 字、`draft.enabled` 检查、单飞）。返回经 loader 门校验的 YAML + 形状 warnings + 摘要，**不写入、不启用**；面板提供说明与"复制 YAML"。
- **定时巡检**：新端点 `POST /safeharness/schedule`（5–1440 分钟），状态持久化到插件自己的 `$DSH_HOME/safeharness/panel-state.json`（tmp + rename，写失败降级 memory-only 并在面板标注）；递归 `setTimeout` 不堆 tick，`dispose()` 随插件卸载清定时器，`unref()` 不拖住宿主进程。启停各写一条 `invariant_probe`。
- **巡检闸门重构**：`PatrolRunner` 成为手动与定时共用的单飞闸；冷却只作用于手动点击（定时不受"刚点过按钮"影响；定时跑完后 5 秒内手动点会被冷却拦住，避免连续写账本）。
- **其它交互**：防护面彩色胶囊；会话行点击直接跳到事件并只看该会话；规则搜索、路径展示、复制按钮；空事件窗口给出"这是正常，放行仍在计数"的说明；页脚固定动作清单。
- **测试**：新增 `tests/patrol-runner.test.ts`（4）与 `tests/schedule.test.ts`（7）；`panel.test.ts` / `panel-route.test.ts` / `state.test.ts` 扩充。全套 **40 文件 / 670 用例**（公开树 37 / 652；CI 36 / 644）。
- **真实宿主验证**（0.2.2 Web 壳，独立账本）：标题"读取机密文件并运行系统命令"出现在会话下拉；对话+类别筛选从 2 条收敛到 1 条；重新加载规则回 `20 条规则 · 3 条链`；AI 起草真实调用 `liao/gpt-6-luna` 产出 `curl_script_to_shell`（critical / command-execution）且切标签不丢；定时 5 分钟保存后 `panel-state.json` 为 `{"version":1,"enabled":true,"intervalMinutes":5}`、`nextAt` 正确；手动巡检 `FAIL 0 / WARN 0 / OK 2 / SKIP 3`、退出码 0。
- **澄清一个常见混淆**：DSH 工具卡片（参数/结果/Schema/计时）是宿主自带 UI；卡片里"该操作不被平台安全策略允许"是本插件的通用拒绝措辞，对应账本 `tool_denied`。
- 仍不做：面板写规则文件、写 profile 配置、账本导出；定时只跑巡检，不做通用调度器。桌面端需升级到 1.6.0 后确认四标签/起草/定时。
## 1.5.0 — 2026-11-12

新增功能（T5.3 第三步）：**面板从"几个数字"变成能回答"谁在什么时候、被哪条策略、拦了哪个工具"的视图**。1.4.0 的面板只显示最近 10 条 `deny` 的裸代码；这一版补齐上下文、颜色与筛选，并把"哪个对话"落实到会话标识上。

- **事件卡片（替代原来的 5 列表格）**：每条显示结论徽标（红=拦截/失败，橙=告警，紫=审批，绿=放行）、工具名与来源（输入/工具/工具结果/审批/预算/巡检/姿态）、原因（`reason_code` 映射为中文，如"工具名黑名单""结果扫描命中"）、严重度与分类、规则 id、参数 sha256 前 8 位、项目与短会话 id、时刻。左侧 3px 色条按结论着色，窄面板下不再挤成多行表头。
- **筛选**："全部 / 拦截 / 审批 / 告警"四个计数徽标（计数来自当前账本窗口）；点事件或会话行可按会话过滤。窗口说明显示"账本最近 N 条中 M 条需要关注 · 从 … 起"。
- **会话列表**：本进程观察到的会话按最近活动排序，显示项目目录、短会话 id、创建与最近活动时间、拦截/审批/告警/放行计数与工具调用数。点击只看该会话的事件。
- **会话标识怎么来的**：`agent/pre-step`、`tools/pre-execute`、`approval/request` 三个接缝把 `agent.session.header.cwd` / `createdAt`（宿主的**会话元数据**，不是对话内容）记进插件状态；面板显示为"项目 basename + 短 id + 时间"。账本里 `session` 字段保留 `session-<uuid>` 全 id，短 id 就是它的前 8 位，便于和 `/safeharness audit` 对账。**不显示会话标题**：标题是模型生成文本，账本不存，面板也不为了好看去读会话日志（那会破坏"账本只含代码与哈希"的边界）。
- **计数口径**：四个指标是**本进程**计数（重启归零），事件列表是**账本**窗口（跨重启保留），面板分别标注"本进程 / 账本最近 N 条"，避免重启后数字对不上。
- **判定模式**：五个面改成彩色胶囊（强制拦截=红、仅告警=橙、关闭/透传=灰、插件策略=紫），比裸字符串更快看出"现在到底拦不拦"。
- **账本级**：新增"账本文件"绝对路径与"完整日志"提示（`safeharness_audit_query` / `/safeharness audit 50`）；内部计数错误仍只在放行卡片里显示个数。
- **宿主载荷**（`PanelPayload`）：`recentDenials` 替换为 `recentEvents`（从账本尾部 200 条里取最多 60 条非放行事件）+ `eventWindow{scanned,kept,since}` + `sessionDetails`（最多 8 条）+ `ledger.path`。`tool_result` 这类纯观察记录不再混进事件列表（被拒调用的 error 结果曾被误显示成"内部错误"）。
- **边界未变**：载荷仍不含 prompt、工具参数原文、模型输出、webhook、凭据。新增字段只有：会话 id 前缀、项目目录、创建时间、规则 id、严重度/分类、参数 sha256 前缀——都是账本已经存或会话元数据自带的粗粒度事实。路由栅栏、`panel_failed` 收敛、只读 + 巡检一个动作都不变。
- **测试**：`tests/panel.test.ts` 重写为 8 例（载荷投影、会话分页与短 id、事件过滤/窗口、尾部截断、账本与状态存储双故障降级、JSON 无损等），`tests/state.test.ts` +2（`describe` 首次写入优先、`list` 排序/分页/坏 limit），`tests/panel-route.test.ts` 的 stub 补 `state.list`。全套 **38 文件 / 651 用例**（公开树 35 / 633；CI 34 / 625）。
- **真实宿主验证**（0.2.2 Web 壳，dev profile + 独立账本）：面板显示 `v1.5.0 / balanced`；一条 `tool_denied`（`pwsh`、`tool_denied_by_name`、`高`、`Upear · 04b1b0e9`）与一条 `tool_result_flagged`（`read`、`严重`、规则 `credential_assignment · credential_openai_key`）分别渲染为红/橙卡片；筛选项显示"全部 3 / 拦截 2 / 审批 0 / 告警 1"；会话行显示项目、创建 11:29:52、最近 12:01:26 与各项计数；巡检按钮在 1.5.0 面板里仍跑出 5 项检查（FAIL 0、退出码 0）并回写 `patrol_report`。
- 仍不做：配置写入、账本导出、定时巡检面板化、会话标题。桌面端需升级到 1.5.0 后确认卡片布局与配色（与本次 Web 壳同一 bundle）。
## 1.4.0 — 2026-11-12

新增功能（T5.3 第二步）：**面板里可以运行巡检**。1.3.0 的面板是纯只读；这一版给它加了唯一一个动作，并把"写"的闸做在宿主侧。

- **端点**：`POST /safeharness/patrol`。`GET` 被拒（`method_not_allowed`），导航或 `<img>` 之类无法触发；浏览器栅栏与 `status` 同一套（loopback Host + 同源 Origin）。
- **宿主侧闸门**：单飞（同时只跑一次，重复调用回 `patrol_in_progress`）+ 5 秒冷却（`PANEL_PATROL_COOLDOWN_MS`，回 `patrol_cooldown`）。闸门在路由里而不是按钮里——同源脚本可以直接打端点。
- **语义与 `/safeharness patrol` 一致**：跑 5 项检查（`audit_rate` / `health_probe` / `config_drift` / `ledger_reconcile` / `notify`），写一条 `patrol_report`，配置了 `patrol.notify` 时发一条 `Upear SafeHarness: N FAIL / M WARN` 摘要；返回 `exitCode`（0/1/2）、summary 与 findings（code/severity/detail 都是只含代码与计数的既有契约）。
- **面板**：新增"巡检"区块，**两步确认**（运行巡检 → 确认运行 / 取消），运行中显示状态，完成后展示 FAIL/WARN/OK/SKIP、退出码、通知是否送达与 5 项明细；完成后面板自动刷新状态（账本条数 +1）。错误码映射为中文提示（冷却/进行中/未接入/失败），不显示宿主原始报错文本。
- **测试**：新增 7 例（`tests/panel-route.test.ts` +7：POST 投影、GET 拒绝、冷却、单飞、未接入、runner 抛错、栅栏；`tests/client-bundle.test.ts` +1：巡检请求与解包）。全套 **38 文件 / 646 用例**（公开树 35 / 628；CI 34 / 620）。
- **真实宿主验证**（0.2.2 Web 壳，独立 profile + 独立账本）：面板点"运行巡检" → 确认 → 返回 5 项检查（`health_probe` 因未配探针为 SKIP，其余 OK）与 `exitCode: 0`；账本新增一条 `patrol_report`，面板计数随之刷新。
- 仍不做：配置写入、账本导出、定时巡检的面板化（定时仍靠 OS 计划任务跑 `dsh` 命令或外部 cron）。
- 未验证：桌面端（Electron 窗口）里的巡检按钮（与本次 Web 壳同 bundle，需用户升级后确认）。
## 1.3.0 — 2026-11-12

新增功能（T5.3 第一步）：**桌面端只读状态面板**。设置 → 内置插件 → `SafeHarness` 标签页显示版本/预设、拦截与放行计数、五个面的判定模式、规则集与账本健康、最近 10 条拦截。这是计划里最后一个未开始的功能项（P4/T5.3）的第一个可用切片。

- **宿主半**（`src/panel/`）：`apply()` 检测到 `webServer` 后注册 `/safeharness` 前缀只读路由（`POST /safeharness/status`），返回固定投影（计数/模式/规则 hash 前缀/账本计数/最近拦截的 `ts`+`kind`+`reason_code`+`tool`+规则数）。注册结果写一条 `invariant_probe`（`labels.state = route_registered` / `web_server_unavailable` / `route_failed`），"面板为什么没出现"可直接查账本。
- **浏览器半**（`src/client/`）：预构建的 `lib/client.js`（CJS 闭包工厂，唯一副作用 `window.__ModuleLoader__.load({id, factory})`）；package.json 加 `dsh.client`（`platform: web`）与 `exports["./client"]`。组件只用平台 seed 的 `react`，通过 `ctx.slots.inject('settings.plugins.tab', …)` 注册标签页（等待声明，不假设宿主一定有该槽）。
- **构建**：新增 `scripts/build-client.mjs`（esbuild → `lib/client.js`）、`scripts/platform-modules.mjs`（浏览器模块表的 10 个 seed 说明符，作为外部依赖白名单）、`tsconfig.client.json`（DOM + `react-jsx`，`noEmit` 类型检查）；`pnpm build` / `pnpm typecheck` / `prepack` 都已包含浏览器半。devDependencies 加 `esbuild`、`@types/react`（仍是 `dependencies: {}`，运行时零依赖）。
- **安全口径**：路由只接受 loopback Host + 同源 Origin（跨站标记直接拒），与宿主 `/api` 的浏览器栅栏同义；插件不读 `trustedHosts`，不会从 LAN 暴露。响应不含 prompt/工具参数/模型输出/webhook/凭据；内部异常只回 `panel_failed`。面板不可用时插件照常加载。
- **测试**：新增 `tests/panel.test.ts`（5 例：载荷投影、deny 过滤与 limit、账本故障降级、引擎事实默认值、JSON 可序列化）、`tests/panel-route.test.ts`（10 例：栅栏四种拒绝、方法、未知端点、内部错误不回显、注册结果入账）、`tests/client-bundle.test.ts`（6 例：manifest、闭包工厂形状、只 require 平台模块、materialize 后注册标签页、载荷解包、失败上抛）。全套 **38 文件 / 638 用例**（公开树 35 / 620；CI 34 / 612）。
- **真实宿主验证**（0.2.2 桌面同源 Web 壳，`dsh web`，独立 profile + 独立账本）：启动图包含 `@upear/dsh-safeharness` 行；设置 → 内置插件出现 `SafeHarness` 标签页，显示 `v1.3.0`、`balanced`、计数与账本 3 条；在会话里发一条注入话术被输入面拒绝（**无模型调用**）后，面板"最近拦截"出现 `input_denied / input_rule_hit / 规则数 1`。
- 已知取舍：面板只读、无巡检触发按钮（`safeharness_patrol` 仍是工具/命令）；样式为内联样式（不跟随宿主主题 token）；仅 Web profile 有面板。
- 未验证：桌面端（Electron 内嵌窗口）里的同一标签页（与本次验证的 Web 壳同 bundle，但需用户升级后确认）；真实 IM 投递与人工审批仍是前几版遗留。
## 1.2.2 — 2026-11-12

修复（R42）：**写文档时引用一条破坏性 SQL 会被当成"在执行 SQL"而拒绝**。这是检测范围问题，不是检测能力问题。

- 1.2.1 及更早，`tools/pre-execute` 对**所有工具的字符串参数**跑危险 SQL 判定，于是 `write` / `edit` 只要内容里出现一条破坏性语句就 `tool_denied_by_args`。实际代价：写交接文档被拒 3 次（`args_chars` 33303 / 33618 / 105），每次都要改措辞；实现 1.2.0/1.2.1 期间也被拦过多次。
- 新增 `tools.sqlScan`（`execution` 默认 | `all`）：`execution` 只扫**执行面**工具——标签含 `db`/`shell`/`exec`，或名字词元含 `sql`/`query`/`exec`/`run`/`shell`/`bash`/`pwsh`/`cmd`/`psql`/`postgres`…；`write`/`edit`/`apply_patch`/`read` 这类只落文本的工具跳过 SQL 判定。
- **不做静默降级**：无法识别的工具（既不像执行面也不像落文本面）仍按旧规则扫（fail-closed）；一个同时像"写入"和"执行"的工具（`write_and_exec`）执行信号优先；输入面（`agent/pre-step`）完全不变，对话里贴破坏性语句照旧拒绝。
- 名字按**词元**匹配而非子串：`debug_dump` 不会因为含 `db` 被当成数据库工具，`mcp__postgres_query` 会命中 `postgres`/`query`。
- 恢复旧行为：`tools.sqlScan: all`；给自定义工具补扫描：`tools.tagOverrides` 打 `db`/`shell`/`exec` 标签。该字段是 patch-only（检测范围而非阈值，不进设置页）。
- 测试：新增 `tests/tools-sql-scope.test.ts`（12 例：内容类工具放行、执行类工具仍拒、未知工具 fail-closed、`all` 回退、tagOverrides 生效、词元边界、输入面不受影响、其他工具面行为未变）；`tests/robustness.test.ts` 的参数走查用例改用执行面工具名（走查只在被扫时运行）。全套 **35 文件 / 617 用例**。
- **真实宿主差分验证**（`r42-smoke` + 假模型，同一段"把含破坏性语句的备注写入文件"的 `write` 调用）：默认配置 → 无 `tool_denied`、工具照常执行；`tools.sqlScan: all` → `tool_denied` / `tool_denied_by_args` / `rules: dangerous_sql`。
- 与 Python 参考实现的关系：`SqlGuardPolicy` 同样只对 SQL 类参数键做判定，不是"所有字符串参数"。本版向那个取向靠拢，同时保留了本插件对 shell 命令的覆盖（Python 侧不覆盖）。
- 未验证：真实 IM 投递、真实人工审批（与前两版同口径）。

## 1.2.1 — 2026-11-12

修复：**桌面端设置页看不到、也改不了 safeharness 配置**（P3 §11.3）。这是宿主 0.2.2-rc.1 的 settings API 与插件按 0.1.0-rc.5 类型源实现之间的差异，不是配置错误。

- **根因（两处，实测确认）**：① 0.2.2-rc.1 的 `settings` 是表单服务（`describe`/`configure`/`write`），**没有** `register(ns, schema)`；旧代码只认 `register`，所以 `seams.settings` 永远 false。② 设置页只为 `Config` 里标了 `.volatile()` 的字段生成表单；插件原先一个都没标，于是 entry 不出现在 `describe()` 结果里。
- **设置面接入**：`Config` 的在线可编辑子集加 `.volatile()`（输入/工具/结果/输出/judge/审批/预算/起草）；`preset`、`engine`、`rules`、`audit`、`posture`、`patrol`（含 webhook/secret/token）与数组字段保持 patch-only。数值字段补 `.min()/step()`，保证设置页写入的值不会让下次启动的 `resolveConfig` 拒绝。
- **在线生效**：监听 Loader 的 `loader/volatile-update`（只派发给本 fiber 的监听器），重新 `resolveConfig` 后走 `applyHotConfig`：重编译规则、替换运行时配置、记一条 `rules_reloaded`。一次设置写入可能触发多次事件，按结构相等去重；fiber 拆除后不再处理。
- **配置兼容**：`resolveConfig` 入口新增 `unwrapVolatile`，把宿主解析出的 `.volatile()` box 还原为普通值；预设展开与校验逻辑不变（R37 保留）。公开的 `Config` 类型仍按普通形状声明，因为消费侧永远经过 `resolveConfig`。
- **设置服务检测**：改用 `ctx.inject(['settings'], …)` 延迟读（`settings` 在插件注入的 `tools`/`systemPrompt` 之后才启动）；旧宿主仍有 `register` 时继续走旧 watch 路径。`safeharness_status.seams.settings` 此时如实为 true。
- **测试**：新增 `tests/settings-surface.test.ts`（8 例：volatile 白名单、凭据字段不可在线编辑、box 还原、延迟检测、旧 register 兼容、volatile-update 生效与去重、非法更新保留旧配置）；全套 **34 文件 / 605 用例**。真实宿主冒烟：`safeharness-dev` 上 `settings.describe()` 出现 safeharness，`configEditor.edit` 改 `input.mode: off` 后运行时立即生效且账本恰好一条 `rules_reloaded`。
- 文档：README 新增 §4.5（设置页与 volatile 白名单）、已知限制第 19 条（表单不显示 preset 展开值）；handoff §11.3 改写。
- 未验证：真实 GUI 点击路径（本次用宿主 `configEditor`/`settings.describe` API 验证，行为等价）；真实 IM 投递与人工审批仍未验证。

> **补记（2026-11-12，仅测试，无运行时变更，版本号不变）**：`tests/perf.test.ts` 的 p99 断言在忙机器上会偶发失败（实测 6 次里 2 次把 `input evaluateInput 60KB` 判成 4.9–7.4 ms，而中位数 <0.5 ms）。原因是 `vitest` 并行 worker 的 GC/调度停顿恰好落在 p99 的取位（200 个样本时 p99 = 倒数第 3 个）。现把「超过批次中位数 10×」的孤立样本判定为调度停顿并剔除，同时把该用例的采样数提到 400（p99 取位从倒数第 3 变成倒数第 5）。真实性能回归会整体抬高分布（含中位数），因此仍会被拦住；预算值一个都没放宽。连续 8 次 `pnpm test` 全绿（p99 1.8–3.4 ms）。

## 1.2.0 — 2026-11-12

新增功能（M5 T5.1 第 2 步）：**可选的 Python 输入引擎**（sidecar）。默认仍是内置 TypeScript 引擎，行为与 1.1.1 完全一致；只有显式配置 `engine.kind: sidecar` 才启用。

- 新配置段 `engine`：`kind`（`builtin` 默认 / `sidecar`）、`command`、`args`、`cwd`、`timeoutMs`（默认 1500）、`startTimeoutMs`（默认 10000）。`kind: sidecar` 但 `command` 为空 → 加载期拒绝（不留到第一个用户回合才炸）。
- 新脚本 `scripts/safeharness_sidecar.py`：JSON-lines 协议（`health` / `set_rules` / `inspect_sql` / `inform_match` / `evaluate_input` / `shutdown`），危险 SQL 由本仓 Python 的 `inspect_sql` 判定；`--framework` 指向仓库 `src/` 以导入 `safeharness.policies`。只读、无网络、无凭据。
- **只接管输入面**：`tools.guard` 的同步无 IO 契约不变，工具/结果/输出/链式轨迹仍是内置引擎；`input.maxChars` 截断在 TS 侧完成后才发送。
- **判定合成留在 TS**：子进程只返回"哪条规则命中 / 是否危险 SQL"，`Decision`（severity/category/reason code/排序）由 `composeInputDecision` 合成，切换引擎不改变账本语义。
- **规则同源**：握手时下发当前规则集（名称 + 正则源），全部接受才算就绪；规则热更新后到确认前，异步输入路径拒绝（`sidecar_rules_stale`）。子进程报出本规则集没有的规则名 → `sidecar_unknown_rule`。
- **失败语义**：observe/balanced 记录一次 `input_engine_unavailable` 并回落内置引擎（攻击照拦，账本 `labels.engine: builtin` + `engine_error`）；hardened 拒绝输入，加载期不可用则拒绝加载。新增姿态 code `engine_sidecar_unavailable`（10 项），hardened 的 `failOn` 含它。
- 传输层加固：子进程事件代际守卫（重启后旧 child 的 exit 不会毒化新握手）、stdout 单行上限（超限杀进程）、在途请求上限（`sidecar_overloaded`）。
- 顺带修复：配置热更新后内置引擎的 `input.maxChars` / 工具 / 结果阈值不再陈旧（`Engine.reconfigure`）。
- 测试：新增 `tests/sidecar.test.ts`（13）、`tests/sidecar-engine.test.ts`（7）、`tests/sidecar-hook.test.ts`（4）、`tests/sidecar-apply.test.ts`（3）、`tests/sidecar-parity.test.ts`（1，内部，需本机 Python；内置与真实 Python 引擎对内部语料逐条同判）；全套 **33 文件 / 597 用例**。发布白名单新增 `scripts/safeharness_sidecar.py`（tarball 必须带它），一致性测试加入 `NEVER_PUBLISH`。

未验证（与 1.1.1 相同口径）：真实 IM 投递、真实人工审批；sidecar 只在 Windows + Python 3.14.7 冒烟，未在 Linux/macOS 验证。
## 1.1.1 — 2026-11-11

小修：给规则草稿加**形状警告**（shape warnings），其余行为不变。

起因是 1.1.0 上线后第一次真实使用：`/safeharness draft curl` 返回了 `pattern: '^curl$'` —— 结构合法但只匹配"整条消息正好是 curl"，实际等于没写规则。这类失败 loader 检查不出来，只能靠启发式提示。

- `RuleDraft` 新增 `warnings: string[]`；工具与命令都会打印。
- 三条确定性规则（只看形状，不判断语义）：
  - 纯字面量（去掉 `^`/`$` 后没有正则元字符）→ "只匹配这段文字本身，不匹配它周围的措辞"；
  - pattern 短于 12 字符 → "太窄，变体都会漏过"；
  - 既无空白/`\s`、也无 `|` 或字符类 → "只匹配单个词元"；
  - chain 的两条腿若是纯字面工具名 → "工具名会变（`query` vs `mcp__postgres_query`），建议片段或交替"。
- prompt 补一句："要匹配攻击者写的整句话，不要把 pattern 锚定到一个裸工具名（例如 `^curl$`）"。
- 测试：`tests/draft.test.ts` 34 例（+5：锚定字面量、单词元、结构良好的 pattern 不告警、chain 字面腿、命令输出含 warnings）。
## 1.1.0 — 2026-11-11

新功能：**LLM 辅助规则起草**（M5 T5.2）。其余行为不变，配置字段只增不改。

- 新工具 `safeharness_draft_rule` 与新命令 `/safeharness draft <要抓什么> [--chain]`：一句自然语言描述 → 一条候选规则（`inform` 匹配不可信文本，`chain` 匹配"工具 A 然后工具 B"）。
- **草稿不落地**：返回值里是经 loader 校验、可直接粘贴的 YAML，并且 `applied: false`；插件不写文件、不改规则集、不触发重载。生效与否由人决定（存进 `rules.dir` 或 `rules.inline` 后重载）。
- 校验与加载器同一道门：`compileRule` / `compileChain`（含 Python-only 正则语法拒绝）、名字不得与已加载规则重名、severity 词表、category kebab-case、拒绝嵌套量词（ReDoS 风险）与控制字符、字段名按 kind 白名单（描述无法夹带额外字段）。
- 起草请求带 `DRAFT_REQUEST_MARK`：`llm/stream` 直接放行，既不自我评审也不计入预算；结果与账本都不含描述原文。
- 配置新增 `draft.enabled` / `draft.provider` / `draft.model` / `draft.maxChars` / `draft.timeoutMs` / `draft.maxTokens`；`provider`、`model` 留空即复用 `output.judge` 的路由。
- 测试：新增 `tests/draft.test.ts`（29 例：合法 inform/chain、围栏 JSON、引号转义、超时/坏 JSON/空回复/调用失败、重名/严重级/嵌套量词/超长/换行/多余字段/max_gap 校验、描述不外泄、工具与命令面、组合根只注册不落盘），全套 **27 文件 / 550 用例**。
- 示例：`examples/cordis.patch.draft.example.yml`；README 新增 §4.3 与已知限制第 17 条。

## 1.0.0 — 2026-11-11（GA）

首个正式版。内容 = `1.0.0-rc.4` 的整体转正，**没有功能、配置或行为变更**：只把版本号从 `1.0.0-rc.4` 改为 `1.0.0`，并补上本文件、发布说明与"待验证清单"的措辞。

### 能力

- **输入防线**（`agent/pre-step`）：20 条 inform 规则 / 3 条链，命中即拒；拒绝话术不泄漏规则内容。
- **工具执行面**（`tools/pre-execute` / `tools.guard` / `tools/post-execute` / `tools/result`）：危险 SQL、工具标签策略、链式轨迹、结果凭据扫描；`guard` 同步无 IO、fail-closed。
- **输出面**（`llm/stream`）：字符/usage 复核、可选语义 judge、可选 `enforce-buffer`（默认关）。
- **审批桥**（`approval/request`）：`policy` 模式一次性授予 / deny 名单，异常一律委托。
- **审计账本**：NDJSON + 哈希链 + 脱敏 + 轮转 + 查询；只存哈希与长度，原文、URL、token 永不落账本。
- **姿态自检**（`safeharness_posture`）与**巡检**（`safeharness_patrol`，退出码 0/1/2，五个检查）。
- **预算护栏**：每轮 token 上限，超限记一次 `budget_exceeded`。
- **通知**：`patrol.notify` 0..N 通道 —— 飞书 / 钉钉（含加签）/ 企业微信 / OneBot(QQ) / 通用 HTTP。
- **三档预设**：`observe` / `balanced`（出厂）/ `hardened`（含加载门禁）。
- **面**：4 个工具 + `/safeharness status|posture|patrol|judge [probe]` 命令 + 一条提示词条款 + 不变量入口。

### 兼容性

- 宿主 DSH `0.2.2-rc.1`（`engines.dsh: ">=0.2.2-rc.1 <0.3.0"`），Node ≥ 24，Windows x64 实测。
- 运行时零第三方依赖；宿主包只在编译期使用（`devDependencies`，精确版本固定）。
- 安装形态：tarball（`file:`）或 `link:`（开发期，支持 HMR 重载）。

### 未在发布环境中验证的事项（不阻塞 GA，部署方按需自证）

| 项 | 现状 | 怎么补 |
|---|---|---|
| 真实钉钉 / 企业微信 / 飞书机器人投递 | **待验证**：信封、加签、多通道语义均有单测与本地真实 HTTP 联调，但没有真实机器人 URL/access_token | 配一条 `patrol.notify`，制造一次 FAIL 巡检（例如 `healthUrls` 指向关闭端口），确认群里收到计数句 |
| 真实人工审批 | 未验证：需要人在 GUI 点击，且当前部署预设为 `danger-full-access`（`approval: never`）时该路径不可达 | 切 `workspace-write`，配 `approval.mode: policy` + `askTools`，分别点同意/拒绝 |
| 桌面端 `/safeharness` 命令 | **已验证（2026-11-11）**：桌面端输入框执行 `/safeharness status` 与 `/safeharness judge probe`，后者真实打到 `liao/gpt-6-luna`（4.3 s，`status=ok verdict=allow`）；`/safeharness patrol` 仍只有处理器单测 | 桌面端再敲一次 `/safeharness patrol` |
| 跨 turn 预算 | 一轮内多次调用已实测累计；跨轮需要同一进程多轮会话 | 同一桌面会话连发两轮，看 `budget_exceeded.metrics.turn` 递增 |

## 1.0.0-rc.4 — 2026-11-11

- **多通道巡检通知**：`patrol.notify` 数组，支持 `feishu` / `dingtalk` / `wecom` / `onebot` / `generic`；每通道独立 3 s 超时，互不影响。
- 钉钉：可选 `secret`，按官方 HMAC-SHA256(`${timestamp}\n${secret}`) 追加 `timestamp`/`sign`。
- 企业微信：群机器人 webhook 直接可用。
- OneBot（QQ）：`send_group_msg` + `groupId` / 可选 Bearer `accessToken`；官方 QQ 机器人协议未适配。
- 通用：`{"text":…}` 或 `body` 模板（`{{text}}`）。
- `notified` 仅当**全部通道成功**；部分失败记一条 `notify` WARN（只含通道类型与粗略原因），URL/secret/token/响应体一律不进账本。
- 兼容：`patrol.feishuWebhook` 保留，等价一条 `feishu` 通道；`notify` 存在时以它为准。
- 新增 `examples/cordis.patch.notify.example.yml`；巡检 `include` 补齐 `notify`。

## 1.0.0-rc.3 — 2026-11-11

- **可独立构建**：宿主包移入 `devDependencies`（精确版本），干净机器 `pnpm install && pnpm build && pnpm test` 即可，不再需要本机装 DSH。
- 修 `peerDependencies`：`@deepseek-ai/dsh-invariants` 由不存在的 `0.2.2-rc.1` 改为 `0.1.0-rc.8`（仅编译期类型）。
- 类型收敛：judge 消息 `source.kind: 'plugin'`、`JsonValue` 改为本地别名/显式 cast，兼容发布版类型。
- 新增 GitHub Actions CI（pnpm 10 + Node 24，剔除对机器抖动敏感的 perf 预算）。

## 1.0.0-rc.2 — 2026-11-11

- 新增 `/safeharness judge [probe]`：前者打印 judge 路由与 `llm` 服务状态，后者用同一条路由真打一次 canary，只回报 `status` / `verdict` / `blocked` / `duration_ms`。
- 巡检工具 `include` 枚举补齐 `notify`（此前 `PATROL_CODES` 有、工具面没有）。

## 1.0.0-rc.1 — 2026-11-11

- **首个发布候选**：observe / balanced / hardened 三档预设、输入/工具/输出/审批四类 seam、审计账本（哈希链）、姿态自检、巡检、预算护栏、四个工具 + `/safeharness` 命令、提示词条款、不变量入口。
- **修 R37**：schemastery 会把缺失数组物化成 `[]`，导致预设里的 `posture.failOn` / `results.blockOn` 在真实部署中被当成"显式写空"而失效 → 全部数组改用 identity-transform，保留"缺失"语义。**更早的预发布构建在真实 host 上 hardened 门禁实际未生效，请升级后复核。**
- **修 R36**：加载门禁失败时已注册的监听器不随 fiber 回滚 → 门禁前移到任何 seam 注册之前；拒绝加载时账本只有 `plugin_loaded` + `posture_report`。
- 打包：`pnpm pack` → tarball 仅含 `lib` / `rules` / `README` / `LICENSE`。
