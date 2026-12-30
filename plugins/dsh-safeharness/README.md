# SafeHarness · 智能体安全中心

在「概览」查看工具策略、审批关联与审计状态。默认 `panelAccess: local` 适用于可信单人环境，管理和使用视图共用本机权限。共享环境可在启动配置中设为 `summary` 仅看汇总，或 `off` 关闭插件面板接口。DSH 自身工具和命令仍需单独授权。

插件随 DSH 运行，可停用插件的操作者或同进程直接调用 Node/fetch 旁路 DSH 服务的第三方插件、跨进程外部子智能体与子进程脚本内部行为均属于应用层物理边界，需结合 OS 沙箱与网络隔离兜底。脱敏账本支持完整性校验，不能防止删除。

[使用手册](https://github.com/JueeeX/Upear-SafeHarnessSuite-dsh/blob/main/MANUAL.md) · [变更记录](https://github.com/JueeeX/Upear-SafeHarnessSuite-dsh/blob/main/CHANGELOG.md) · [示例配置](https://github.com/JueeeX/Upear-SafeHarnessSuite-dsh/tree/main/examples) · DSH 0.4.0-rc.2 / 0.3.0-rc.5 / rc.4 / rc.3 / rc.2 · Node ≥ 24 · Apache-2.0

候选版本 `1.28.0-rc.8` · 本地试装 `& $dsh plugin --profile <profile> add "file:<path>\upear-dsh-safeharness-1.28.0-rc.8.tgz"`

打开会话的「安全视图」，按轮查看主模型请求、工具审批、返回和下一步携带的回执。在真机演练详情中点击「查看模型与工具调用轨迹」也能查看。轨迹仅在本机管理模式下保留有限的内存记录。详见[手册中的调用轨迹](MANUAL.md#调用轨迹)。

自动化测试会分别统计风险阻止、目标防线拦截、模型明确拒答和正常业务完成。遇到提前拦截，可在「查看待核对用例」确认本轮实际执行到了哪一步。详见[核对真机演练结果](MANUAL.md#核对真机演练结果)。

多轮演练可在同一会话连续关联告警、核查性能和预览交接，逐轮查看技能调用、重试和拦截依据。配套业务数据集单独维护。真实工具的工单授权需要可信宿主接入，默认安装不会从聊天内容推断权限。接入和演练步骤见手册的「多轮工单」。

试点前可从插件目录运行 `node lib/check-ordinary.js ordinary.json`，用正常文本的 JSON 数组检查误拦风险。追加候选规则目录即可对照新增命中。程序在本机运行，只输出汇总。

先在独立测试配置中选择 `balanced`，把需要确认的工具填入「需审批工具」，审批桥保持「透传宿主」。在允许弹出审批的会话中检查一次同意、一次拒绝和一次正常调用。概览可查看基础策略、审批关联和审计状态。审批同意只表示获得执行许可，最终是否成功请查工具返回结果。

默认工具结果只告警，原文仍可能到达主模型。处理机密信息前请配置 `results.mode: enforce` 和拦截类别。要求先审后发时选 `output.mode: enforce-buffer` 和 `output.bufferOverflow: deny`，用户将等待整条回答完成。试点配置和回滚步骤见随包手册第 3 节。
