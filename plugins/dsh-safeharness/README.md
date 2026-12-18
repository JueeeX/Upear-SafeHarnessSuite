# SafeHarness · 智能体安全中心

在对话的「安全视图」选择业务场景、加强审批或限制工具。管理员在下方切换到「管理视图（演示）」即可编辑、试算和绑定规则包。两种视图共用本机权限，尚未接入账号鉴权。

插件随 DSH 运行，可停用插件的操作者或同进程直接调用 Node/fetch 旁路 DSH 服务的第三方插件、跨进程外部子智能体与子进程脚本内部行为均属于应用层物理边界，需结合 OS 沙箱与网络隔离兜底。脱敏账本支持完整性校验，不能防止删除。

[使用手册](https://github.com/JueeeX/JueeeX-Upear-SafeHarnessSuite-dsh/blob/main/MANUAL.md) · [变更记录](https://github.com/JueeeX/JueeeX-Upear-SafeHarnessSuite-dsh/blob/main/CHANGELOG.md) · [示例配置](https://github.com/JueeeX/JueeeX-Upear-SafeHarnessSuite-dsh/tree/main/examples) · DSH 0.3.0-rc.2 / 0.2.2-rc.5 / rc.3 · Node ≥ 24 · Apache-2.0

版本 `1.27.1` · 安装  `& $dsh plugin --profile <profile> add "file:<path>\upear-dsh-safeharness-1.27.1.tgz"`
