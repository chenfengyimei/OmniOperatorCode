# 工程能力参考矩阵

按 Git 对象只读复核，禁止执行或导入参考工程。具体测试须随实现节点留证。

| 节点 | 固定版本与源码 | 采纳、限制及对应复验 |
| --- | --- | --- |
| N65–76 | dsh bb6cdc38 packages/llm/llm/src/assembler.ts、tests/assembler.spec.ts，codex 640a5d9e codex-rs/models-manager/src/cache_identity_tests.rs | 按索引合并流，账号隔离缓存。拒绝缺少真实调用标识的工具，测试截断及未知费用 |
| N71–76 | opencode ea5c2690 packages/ai/src/protocols/anthropic-messages.ts、test/error-partial.test.ts | 部分文本只供诊断，工具等待完整响应。验证流中断和版本差异 |
| N77–88 | dsh bb6cdc38 packages/fs/fs-observation-policy/src/index.ts、shell/tool-bash/src/background.ts | 按会话观察版本，增加持久归属和并发取消测试，不能只依赖内存 |
| N83–88 | opencode ea5c2690 packages/core/src/file-mutation.ts、test/file-mutation.test.ts，codex 640a5d9e codex-rs/apply-patch/src/file_update_tests.rs | 保留 BOM，冲突拒绝，复验末行、不同宿主并发与部分写恢复 |
| N89–94 | dsh bb6cdc38 packages/lsp/lsp-stdio/src/host.ts、tests/typescript-server.e2e.ts、packages/mcp/mcp-client/src/generation.ts | 规范工作区、按代次回收，拒绝跨目录或过期服务，验收真实语义定位 |
| N92–94 | codex 640a5d9e codex-rs/skills/src/loading.rs，opencode ea5c2690 packages/core/src/mcp/stdio.ts | 只读元数据与隔离 stdio，拒绝任意宿主执行 |
| N95–100 | codex 640a5d9e codex-rs/git-utils/src/trust.rs、baseline_recovery_tests.rs | 区分主库及工作树，只对私有副本应用恢复，测试引用并发与重启 |
| N101–112 | 旧 OmniOperator 0bd67365 agent/src/omni/adapters/persistence/omniweave_delivery.py、agent/tests/v2/core/test_v2_omniweave_engineering_binding.py | 独立验证者、来源和撤销复核，不迁移旧表。测试失效证据和未核销操作 |

## 联验后的复核

| 节点 | 本次重新查看的固定文件 | 采纳及限制 |
| --- | --- | --- |
| N80 | DSH bb6cdc38，packages/core/tools/src/json-schema.ts 及 tests/json-schema.spec.ts | 递归检查对象和数组，拒绝无边界声明及未执行的关键字。保留原 RT 标量入口。验证见 structured.test.ts |
| N85 | OpenCode ea5c2690，packages/core/src/tool/plugin/grep.ts 和 packages/util/test/glob.test.ts | 分开字面值和模式、限制输出。相对路径按分段匹配，拒绝复杂回溯。tree.test.ts 验证权限收缩和计算上限 |
| N89、N92 | Codex 640a5d9e，codex-rs/skills/src/loading.rs | 先验证元数据，再按需读取正文和允许的资源。技能不附带可执行能力。project-context.test.ts 验证跨主体隔离、撤销及历史复核 |
| N97–100 | Codex 640a5d9e，codex-rs/git-utils/src/baseline_recovery_tests.rs | 采用工作区互斥和可重查事实。对未确认写入只检查，不重放。git.test.ts 使用临时 Git 双端和 SQLite 两次重开 |

## 最终候选增量复核

- N79–82、N87 对照 DSH bb6cdc38 的 `packages/shell/tool-bash/src/background.ts`。分开记录运行结果和后台状态，实际期限由 K12 提交及容器监督决定。验收见 bridge、lease 和 download 测试。
- N83–86 对照 OpenCode ea5c2690 的 `packages/core/src/file-mutation.ts`。保留 UTF-8 及 BOM，再加物理文件身份、跨页别名和版本重检。仓库在提交目录间切换，不向模型交付用户路径。
- N90、N91、N94 对照 DSH bb6cdc38 的 `packages/lsp/lsp-stdio/src/host.ts`。沿用工作区正规化与受控文本读取，服务每次重握手，原进程不跨代共享，见 workbench 测试。
- N95、N97、N98、N106 对照 Codex 640a5d9e 的 `codex-rs/git-utils/src/trust.rs`。区分受管库与任务工作区。不继承原始主库的钩子、对象目录和远端配置。repository 测试独立验证合成、归档、物理篡改、确认丢失和双端核查。
