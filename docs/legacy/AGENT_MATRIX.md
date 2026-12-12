# 成熟 Agent 项目参考矩阵

N05 · 设计 1.0 · 2026-12-12 · [安全场景与观测](../architecture/ISOLATION.md) · [内核阶段研究](../specifications/KERNEL_BASELINE.md)

对本地 `xuexi/` 三个 Git 快照只读走查，以链接内的完整提交号定位。链接描述相应代码片段，不能据此推断整个产品的隔离强度。没有运行、复制或把上游代码引入工作区依赖。下表最后一列是本项目拟验证的结果。

| 参考 | 固定源码与观察 | 本项目采用与修正 | 未沿用的部分 | 复验 |
| --- | --- | --- | --- | --- |
| DSH | [SandboxExecutionPolicy](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/sandbox/sandbox/src/index.ts#L52-L100) 按调用传递策略，区分完整和部分支持 | 将范围和约束固定为本次快照，逐维度记录证据 | 不以单个文件模式代表整套隔离 | N06、N08 · I01、I02 |
| DSH | [defaultProbeSeatbelt](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/sandbox/sandbox-local/src/index.ts#L87-L110) 使用实际运行器探测 | 加入允许和拒绝对照，绑定平台和配置版本 | 不将探测程序成功退出视作全部限制生效 | N07 · I01 |
| DSH | [isPathUnder](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/fs/fs-sandbox/src/containment.ts#L41-L71) 比较路径及祖先物理身份 | 同一物理写目标只登记一次，身份变化后停止使用 | 不以字符串前缀或一次检查代替访问时约束 | N09 · I03、I04 |
| Codex | [SandboxExecRequest](https://github.com/openai/codex/blob/640a5d9e2442628656617620ff45059c2c2aacc2/codex-rs/sandboxing/src/manager.rs#L89-L141) 区分程序、工作目录、平台及网络上下文 | 从不可变策略产生后端执行请求，平台参数只在可信层组装 | 不暴露原生句柄和后端选择给普通调用者 | N06、N07、N16 · I01、I13 |
| Codex | [目标匹配](https://github.com/openai/codex/blob/640a5d9e2442628656617620ff45059c2c2aacc2/codex-rs/network-proxy/src/policy.rs#L158-L177) 与 [ExecutionScope](https://github.com/openai/codex/blob/640a5d9e2442628656617620ff45059c2c2aacc2/codex-rs/network-proxy/src/proxy/execution_scope.rs#L1-L38) 分开处理规则和执行归属 | 目标与执行生命周期共同约束，取消时回收通道 | 不开放通用隧道或不受控的上游代理 | N12 · I07 |
| Codex | [ActiveCredentialSource](https://github.com/openai/codex/blob/640a5d9e2442628656617620ff45059c2c2aacc2/codex-rs/network-proxy/src/credential_broker/registry.rs#L24-L99) 将来源、目标绑定与请求头处理关联 | 凭证仅由可信发送端代用，测试服务验证匹配情况 | 不把原值交给任务，不接入具体模型提供商 | N13 · I08 |
| OpenCode | [ignoresCase](https://github.com/anomalyco/opencode/blob/ea5c269094dd28e5269497f21c37d666747f0b41/packages/core/src/permission/policy.ts#L9-L36) 区分路径动作与平台语义 | 按实际卷能力和物理身份判断冲突 | 不把全局转小写视作路径等价证明 | N09 · I04 |
| OpenCode | [Ownership](https://github.com/anomalyco/opencode/blob/ea5c269094dd28e5269497f21c37d666747f0b41/packages/process-daemon/src/ownership.rs#L8-L51) 区分状态、代次和期限 | 进程监管记录环境身份与归属代次，迟到证据不能释放新环境 | 不引入产品守护进程及交接协议 | N10、N14 · I05、I11 |
| OpenCode | [有界输出读取](https://github.com/anomalyco/opencode/blob/ea5c269094dd28e5269497f21c37d666747f0b41/packages/core/src/shell/capture.ts#L145-L165) 与[本地采集](https://github.com/anomalyco/opencode/blob/ea5c269094dd28e5269497f21c37d666747f0b41/packages/core/src/shell/capture.ts#L219-L232) 分层 | 分别限制采集、存储与返回量，按字节观察实际占用 | 不默认落盘保存完整命令输出，不承诺因此限制 CPU 或内存 | N10、N11 · I05、I06 |
| OpenCode | [重启清理](https://github.com/anomalyco/opencode/blob/ea5c269094dd28e5269497f21c37d666747f0b41/packages/core/src/session/execution/restart.ts#L1083-L1105) 结合先前状态及仍活跃的任务核对残留 | 用独立环境证据和效果记录处理恢复窗口，重复核查不重复执行 | 不移植会话或子 Agent 的恢复调度 | N14、N15 · I09、I10、I12 |

后续每个节点开始前复查相关来源，在本节点验收记录登记提交、适用边界、采纳和放弃理由、改进及验证用例。N15、N16、N17 还要跨项走查隔离、权限、凭证、恢复与旧消费者的协作。I14 的单键去重和租约代次由本项目 [P07](../protocols/P07.md)、[P13](../protocols/P13.md) 主导。没有可信上游依据的需求标为本项目设计。

可选执行 `node scripts/check-n05.mjs --references xuexi`，只读核对三个固定提交中的文件、行范围和符号。日常检查和 CI 不要求本地参考目录。
