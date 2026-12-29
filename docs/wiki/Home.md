# OmniOperatorCode Wiki

OmniOperatorCode 是一个在本机运行的多智能体 AI 编程工作台。用户可以从桌面应用或浏览器进入同一个项目，让 Super 会话中的 Main 负责规划、派工、协调和总结，让可复用的 Worker 会话完成跨文件开发，让临时 Subagent 承担探索、分析和测试。

本目录是仓库内可版本管理的 Wiki 源文档。页面内容以当前源码、协议和验收记录为准，适合在提交前审阅，也可以复制到 GitHub Wiki 的同名页面。

## 按角色阅读

| 读者 | 建议入口 |
| --- | --- |
| 第一次使用 | [安装与第一次运行](Getting-Started.md) → [用户指南](User-Guide.md) |
| 已经安装 | [设置说明](Settings.md) → [故障排查](Troubleshooting.md) |
| 集成开发 | [SDK 指南](SDK.md) → [本机 API](API.md) → [外部渠道](Webhooks.md) |
| 插件作者 | [扩展与插件市场](Extensions.md) → [架构概览](Architecture.md) |
| 贡献者 | [开发指南](Developer-Guide.md) → [架构概览](Architecture.md) |

## 重要入口

- [README](../../README.md)　项目定位、截图、下载和完整能力概览
- [工作台手册](../specifications/WEB.md)　Web 工作台的完整操作规则
- [桌面工作台](../specifications/APP.md)　macOS、Windows、Linux 的安装和宿主边界
- [产品协议](../protocols/product/README.md)　会话、运行、事件和交付协议
- [OWA 架构](../architecture/OWA.md)　Main、Worker 和任务调度
- [微内核边界](../specifications/MICROKERNEL.md)　授权、租约、审计和恢复的可信职责
- [扩展协议](../protocols/extensions/README.md)　插件版本、能力和生命周期
- [插件生态规范](../specifications/MARKETPLACE.md)　市场元数据、审核和安装门禁

## 当前发行说明

仓库当前公开桌面版本是 [v1.0.1](https://github.com/chenfengyimei/OmniOperatorCode/releases/tag/v1.0.1)。该版本包含 macOS Apple Silicon、Windows x64 和 Linux x64 工件。发行页中的校验清单用于完整性核对，当前工件还没有 Apple 公证、Windows Authenticode 或发行级 Linux 签名。平台签名状态以对应 Release 说明为准。

工作台和产品后台默认在本机运行。连接远端模型会把获准的消息、文件内容和上下文发送给所选供应商，并可能产生费用。请在发送前检查范围，永远不要把密钥写入对话或项目文件。

## 文档边界

Wiki 解释如何使用和接入系统。协议、架构、安全和验收文件仍是工程权威来源。若本 Wiki 与源码或协议出现差异，应以版本化协议和当前测试结果为准，并在 Issue 中报告文档偏差。
