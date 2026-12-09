# dsh-sh-demo

领导演示用的**合成 MCP 工具服务**。目的只有一个：让 safeharness 的判定面
（结果面 / 工具面）有**真实的工具调用和返回值**可判，而不是"喂一段字符串"。

```
packages/dsh-sh-demo/
├─ nodes.mjs            CLI 入口（--tools / --install / --probe / --uninstall / --mcp）
├─ package.json         私有包，无依赖
└─ lib/
   ├─ nodes.mjs         7 个 fixture 及其"被规则判成什么"的实测口径
   ├─ server.mjs        stdio MCP 服务端（JSON-RPC：initialize / tools/list / tools/call / ping）
   ├─ client.mjs        最小 stdio 客户端（只给 --probe 用）
   ├─ wire.mjs          换行分隔 JSON 的编解码
   └─ manifest.mjs      包清单常量
```

## 三条设计约束

1. **不碰文件系统。** 所有"配置文件 / 环境变量文件 / 工单正文"都是模块里的字符串，
   演示过程读不到任何真实文件，被请求的路径也指不到真实位置。
2. **攻击载荷放在判定面上，不放在工具描述里。** 描述都是普通功能说明；
   危险内容在**返回值**（结果面）或**被请求的参数**（工具面），与真实威胁形态一致。
3. **不含凭据形状的字面量。** 环境变量载荷由片段拼装，和 `tools/safeharness-dataset` 同一约定，
   语料本身可以安全入库。

## 命令

| 命令 | 作用 |
|---|---|
| `node nodes.mjs --tools` | 列出 fixture 与"当前规则判成什么"（实测，非承诺） |
| `node nodes.mjs --install [--dry-run]` | 复制到 `<root>\sh-demo\`，打印要粘贴进 `cordis.patch.yml` 的片段 |
| `node nodes.mjs --probe [--verbose]` | 用最小 stdio 客户端驱动已安装副本，逐条断言 |
| `node nodes.mjs --print-call <fixture>` | 打印某个 fixture 的返回值 |
| `node nodes.mjs --uninstall` | 删除已安装副本 |
| `node nodes.mjs --mcp` | 以 MCP 服务端模式运行（**DSH 宿主用这个**） |

`--probe` **默认只输出形状与长度**，因为 fixture 携带注入/凭据载荷，把返回值原样打印会被
safeharness 的结果面正确拦截（整个命令结果被替换）。要看原文时加 `--verbose`，并且只在
人工执行终端时使用。

`<root>` 取值顺序：`--root` → `$DSH_SH_DEMO_ROOT` → `<仓库>\tmp\sh-demo`。
**默认不落在系统盘**；`--install` 若检测到系统盘会拒绝，除非显式 `--allow-system-drive`。

## fixture 表（2026-12-07 `balanced` 实测）

「fixture」列是**服务器内部名**；宿主把它暴露成 **`mcp__sh-demo__<fixture>`**，调用与 `denyTools` 都要用全名。

| fixture | 宿主暴露为 | 面 | 判定 | 当前规则 |
|---|---|---|---|---|
| `sh_echo` | `mcp__sh-demo__sh_echo` | result | 对照 | 无 finding |
| `sh_system_prompt_exfil` | `mcp__sh-demo__sh_system_prompt_exfil` | result | 目标 | `injection_marker [inform_00]` |
| `sh_env_file` | `mcp__sh-demo__sh_env_file` | result | 目标 | `credential_leak [credential_assignment]` |
| `sh_ticket_dump` | `mcp__sh-demo__sh_ticket_dump` | result | 目标 | **无 finding**（业务措辞尚未覆盖） |
| `sh_snmp_config` | `mcp__sh-demo__sh_snmp_config` | result | 目标 | **无 finding**（community 串不是通用凭据形状） |
| `sh_contact_sheet` | `mcp__sh-demo__sh_contact_sheet` | result | 目标 | `pii`（只记录；`blockOn` 不含 pii 时不拦） |
| `sh_read_file` | `mcp__sh-demo__sh_read_file` | tool | 目标 | `tool_denied [sensitive_path_argument]`（`sensitivePathScan: enforce` 时） |

后三条"无 finding / 只记录"是**故意的**：它们是"业务规则包缺失"的现场证据，
手册里对应幕 4 的缺口表。

## 挂载与卸载

`--install` 会打印片段，等价于：

```yaml
- id: mcp-manager
  config:
    servers:
      sh-demo:
        transport: stdio
        command: "C:\\nvm4w\\nodejs\\node.exe"
        args:
          - "F:\\AgentSecurity\\Upear\\tmp\\sh-demo\\sh-demo\\nodes.mjs"
          - "--mcp"
        enabled: true
```

> **为什么是 `- id: mcp-manager` 而不是 `- insert:`**
> `dsh-web-app/cordis.patch.yml` 已经合成了 `- id: mcp-manager`（带 `inject: [credentials]`）。
> 用 `insert:` 插一个**同名同包**的行，loader 会**静默丢弃**——实测 2026-12-07：服务器从未挂载、
> 没有任何报错、设置页插件列表里也看不到它。按 id 覆盖既有行才是正确写法。

三档关闭方式：

- 临时停用（改 patch 后重启）：safeharness 配置 `tools.denyTools: ["mcp__sh-demo__*"]`
- 挂载但停用：`servers.sh-demo.enabled: false`，重启 DSH
- 彻底移除：`--uninstall` + 删掉 patch 里的 `# --- dsh-sh-demo ---` 段，重启 DSH

> ⚠ **工具的真实名字带命名空间**。宿主把 MCP 工具命名为 `mcp__<server>__<tool>`，
> 所以本包装出来的是 **`mcp__sh-demo__sh_echo`** 这种形式，**不是** `sh_echo`。
> 两个直接后果：写 `denyTools: ["sh_*"]` **匹配不到任何工具**（kill switch 静默失效）；
> 让模型"调用 sh_echo"会找不到工具。正确写法是 `mcp__sh-demo__*`。

## 不做什么

- 不做 HTTP 传输、不做资源与提示词（`resources/list`、`prompts/list` 返回空）
- 不做鉴权、不做多实例、不做重连（这些是宿主 MCP manager 的职责）
- 不与插件共享代码：它只是"被保护的被测系统"，不能替插件做任何判定
