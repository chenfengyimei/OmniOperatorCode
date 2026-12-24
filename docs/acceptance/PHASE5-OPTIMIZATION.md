# 第五阶段优化验收记录 · 工程能力

2026-12-23 · dev@8ca8a11 加工作树 · macOS arm64，Node 24.16.0，pnpm 11.25.0 · [计划](../roadmap/PHASE1-6-OPTIMIZATION.md) · [报告](../reviews/05-engineering.md) · [ADR-244](../decisions/README.md#adr-244-绑定工程快照执行事实和引用保护)

## 范围和兼容评审

依据[归档节点](../roadmap/PHASE5.md)和[参考矩阵](../legacy/CODING_MATRIX.md)，采用原观察绑定、BOM 和换行保持、代次隔离、显式清理、受管引用的精确旧值。没有引入宿主命令执行、自动依赖安装或用户 Git 配置。新增三个版本化的进程内入口，原声明、RT 投影、普通 SDK 和历史锁保留。使用和降级边界见[运行手册](../specifications/CODING.md#受信工程输入和按操作读取结果)。

| 门槛 | 可复现结果 |
| --- | --- |
| 大文件、多段和冲突 | [工程专项](../../tests/engineering/project.test.ts)使用 5000 行含中文、双引号、反斜线及补充平面字符的 CRLF 文件。JSON 分页不超过 4000 字节，拼回与原文相同。一次预览首尾两处，保留 BOM。过期、错文件、游标污染、歧义和重叠均拒绝。原文无写入 |
| 单笔回执 | 3500 个引号触发紧凑回执。实际工程宿主、RT 绑定与临时结果文件，模拟客体、Client 和登记。摘要一致才读出真实目标，内容换掉后进入核查，未清除占用。旧小回执保留 |
| 多包、影响和验证 | 受信投影装配 app → sum → calc，逐包校验字节和版本。缺锁、替换、重复和脚本拒绝。依赖目录禁止编辑。JS 核心变更选择核心和依赖方 Python 套件，缺覆盖、缺证明或变更候选拒绝，套件历史为合成数据 |
| 语言、服务与撤权 | 真实内存语言服务先观察 TS 使用方的 2322 错误，通过 JS 修改预览、新快照和重新分析归零。EX 禁用中止在途请求、排空清理，旧代次和失效树被拒。[本机服务](../../tests/isolation/workload.test.ts)由 EX 经受信工程输入调用固定 Seatbelt 隔离 SQLite 检查，验证 ready、续期、quick_check、停止、销毁及锁变化。另验长于十秒的原生等待和取消 |
| Git、模型、兼容 | 六个永久名称的大小写及分支、标签均拒绝，普通分支允许。单文件客体名单由工程检查同步核对。[Git 专项](../../tests/engineering/git.test.ts)真实临时仓库及两个文件型远端，丢信和精确旧值另测。模型采用本机回环与合成流，无外部调用 |

## 验证

使用独立临时 HOME、XDG 和临时目录，禁用用户容器引擎。各组结果有重叠。

- `pnpm run check:engineering` 通过 MD 12、EX 8、CP 24 份 Schema 和 41 组原声明。`pnpm exec vitest run tests/engineering/git.test.ts tests/architecture/dependencies.test.ts` 31 项通过。
- `pnpm exec vitest run tests/engineering tests/models` 138 项通过、18 项专用 Linux 环境跳过。补上真实跨语言修复和服务装配后，`pnpm exec vitest run tests/engineering/project.test.ts tests/architecture/engineering-inputs.test.ts tests/isolation/workload.test.ts` 9 项通过。
- 19 个文件的 SHA-256 为 `8debf5eb5b7991af4c41d146099027bfc1fbcd9b2ab85f7a88deeb6e6b540af6`，路径顺序拼接路径、NUL、文件、NUL。包括本轮 coding、domains、tests/engineering 变更，两个 guest 文件、check-architecture.ts、check-engineering.mjs、架构目录的 dependencies 和 engineering-inputs 用例，以及 tests/isolation/workload.test.ts。
- `pnpm run verify` 退出码 0，137 个文件通过、8 个跳过，1237 项通过、40 项跳过。包括全量类型、架构、协议、安全、恢复、模型、产品和工作台入口短测。补写报告后 `git diff --check` 通过。

## 结论与回退

第五阶段本机门槛通过。尚未在专用 Linux 引擎验证新的客体文件，也未联验 Windows、实网供应商、生产依赖安装、真实远端或长稳。没有把候选预览算成提交，也没有将合成的跨语言测试证据计作 Python 进程执行。回退时先停新描述、排空插件、核对每个未决键与服务停止。旧记录走原绑定，新审批不能继承；快照保护继续保留。
