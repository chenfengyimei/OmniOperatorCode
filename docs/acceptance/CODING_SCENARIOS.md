# 第五阶段 · 工程场景与故障复核

对应受测提交 [88dc995](https://github.com/chenfengyimei/OmniOperatorCode/commit/88dc99531cb00effb3828e625136e49704ad1d0c)。以下 A–O 是本轮测试入口索引。每个结论只覆盖实际断言。执行环境和复验命令见[运行手册](../specifications/CODING.md)。

| 组 | 核验对象 | 实际断言与边界 |
| --- | --- | --- |
| A | [协议及拒绝](../../tests/engineering/contracts.test.ts) | MD、EX 和 CP 版本与非法输入，按协议拒绝额外字段和状态跳转，生成和兼容性另由 check:engineering 复核 |
| B | [模型调用](../../tests/models/providers.test.ts) | 本地 HTTP/SSE 三种协议均形成工具建议，回填后形成最终回答。截断拒绝执行，计量保留原始未知部分 |
| C | [路由与持久预算](../../tests/models/providers.test.ts) | 角色约束、不可变配置、外发拒绝、金额与请求上限。独立账本两次重开，已结算一笔，未知两笔，额度不重置 |
| D | [程序登记](../../tests/engineering/development.test.ts)、[一次性探测](../../tests/engineering/probe.test.ts) | V3 固定程序追加参数，拒绝请求替换、过期、替换目标与重复消费。真实 K12 同目标两次审批并按顺序输出 |
| E | [范围与后台作业](../../tests/engineering/jobs.test.ts) | 目标或凭证单独审批，模拟 K12 围栏、租期丢失和未清理状态。长作业物理续期未测 |
| F | [观察与补丁](../../tests/engineering/tree.test.ts) | 文件观察、BOM、CRLF、目录别名、过期游标、重复键、整批失败不产生部分写入。多文件原子预检在内存中完成 |
| G | [依赖投影](../../tests/engineering/inputs.test.ts)、[隔离动作](../../tests/engineering/actions.test.ts) | 回执、环境、来源、工具链和锁校验。在真实容器内运行 Node 加载合成的离线依赖，无 npm 网络、无安装脚本 |
| H | [语义与规范](../../tests/engineering/intelligence.test.ts) | 跨文件定义、引用、类型错误、Unicode 边界和失效快照。无外部 LSP 进程 |
| I | [技能与 RPC](../../tests/engineering/extension-ports.test.ts)、[HTTP](../../tests/engineering/mcp-http.test.ts) | 检查数据摘要、授权、RPC 代次、取消与去重。真实回环服务验证 JSON 和 SSE，拒绝会话切换、重定向及截断。独立容器另验 stdio |
| J | [多语言 Worker](../../tests/engineering/worker.test.ts) | 六个合成输入分别经 3 次审批读改测，随后每个关闭并重开两次，核对正文、操作和回执。三种行为断言，三种编译或语法检查 |
| K | [Git 工作树](../../tests/engineering/actions.test.ts) | 仅在容器私有仓库生成双文件候选，主树不变。未结算不能恢复，候选两次重开一致，损坏工件拒绝读取 |
| L | [Git 目标与发布](../../tests/engineering/git.test.ts) | 临时工作树上精确旧值更新，两个 file 远端提交一致。确认丢失进入部分完成，模拟重开两次只核查，不重发 |
| M | [选测、审查和交付](../../tests/engineering/evidence.test.ts) | 反向依赖、缺覆盖、失效测试、过期、零断言、未核销、独立审查和修订替换均有拒绝路径 |
| N | [OWA 与真实隔离](../../tests/engineering/owa.test.ts) | 模型为本地 SSE。Main 无工具，Worker 读改测。另一场景先核对失败退出码，再修复并验证，不把基线失败计作修复后成功。5 或 6 个模型请求，3 或 4 次独立审批，结果与停止证据同时核验 |
| O | [真实模型驱动](../../scripts/engineering-live.mjs) | [N110](N110.md) 记录配置检查，零次外发，真实模型未测 |

## 30 个可重复故障

[固定用例](../../tests/engineering/faults.test.ts) 可用名称筛选，例如 `pnpm exec vitest run tests/engineering/faults.test.ts -t F26`。模拟行为的次数与真实崩溃测试分别报告。

| 编号 | 实际故障 | 必须保持的结果 |
| --- | --- | --- |
| F01–F05 | 丢失原键、无回执、未清理、待核查、未知效果 | 不读取候选，不得换键重试，不相关工作区仍可用 |
| F06–F10 | 其他操作的回执、非摘要结果、未证明写入、非法修订、意图尚未结算 | 再核查一次仍不释放 |
| F11 | 写后丢失返回，先观察旧内容，再两次观察新内容 | 只有一次结算事件 |
| F12–F17 | 预检后撤权、内容摘要变化、第二项失败、别名冲突、丢失确认、并发修改 | 不部分写入，确认丢失时只返回原候选 |
| F18–F22 | 分配替换、任务修订、代次替换、策略收紧、到期 | 原范围不能复用 |
| F23–F24 | 保存发送记录失败、查询后撤权 | 远端发送次数为零 |
| F25–F30 | 发送前不明、回执丢失、停止未证实、观察失败、引用竞争、最后提交失败 | 恢复只核查，正确区分已发布、冲突和待核查 |

独立 [SQLite 用例](../../tests/engineering/ledger.test.ts) 复验重开、单写者和跨项目拒绝。[隔离集成](../../tests/integration/isolated.test.ts) 复用实际进程退出、效果丢失与连续重启，不将它扩大解释为真实远程 Git 或任意物理工作区的断电测试。

## c609a85 本地增量

以下为联验后独立补验，未把受测版本混合计数。新增用例随 pnpm run verify 在 macOS 验证。已列出的受信端口测试只覆盖各自断言。

| 组 | 新增证据 |
| --- | --- |
| A | [结构参数](../../tests/engineering/structured.test.ts) 复核 V1 标量兼容、V2 嵌套字段和未发送整批拒绝 |
| F | [检索](../../tests/engineering/tree.test.ts) 覆盖可见集合变化、正则子集及查询上限 |
| G | [依赖镜像](../../tests/engineering/mirror.test.ts) 回环 HTTPS 和真实 SB 代用，授权和结算使用受信端口替身 |
| H、I | [项目上下文](../../tests/engineering/project-context.test.ts) 真实 OWA 项目 SQLite 及受信技能快照 |
| L | [临时双端](../../tests/engineering/git.test.ts) 工程账本持久核查，真实 file 双端、真实标签，三方合成独立测，操作回执使用替身 |
| M | [发现](../../tests/engineering/catalog.test.ts) 和[选测](../../tests/engineering/evidence.test.ts) 跨语言标志、目录约束、共享锁变化、全模块覆盖 |

## 最终候选 9074015 增量

下表补充前述 A–O 的历史覆盖。与 [N112](N112.md) 共同记录受测版本。需要真实后端的断言在专用 Linux 下运行，默认 CI 继续显式跳过。

| 组 | 新增证据 | 断言 |
| --- | --- | --- |
| D、E | [开发桥](../../tests/engineering/bridge.test.ts)、[客户机重连](../../scripts/engineering-bridge.mjs)、[续租](../../tests/engineering/lease.test.ts) | 拒绝旧代、票据重放和无效续期。原键重连只读核查。操作长于首租期时，对照成功续期与授权失效终止 |
| F、K、L | [实体仓库和集成](../../tests/engineering/repository.test.ts) | 521 个文件，9 个分块。校验物理别名、过期观察和撤权。两个任务按精确旧值合成受管版本，拒绝冲突覆盖。两次账本重开核对已生效目标。验证标签与归档 |
| G | [受信下载](../../tests/engineering/download.test.ts)、[挂载运行](../../tests/engineering/actions.test.ts) | 真实回环 HTTPS 和凭证代用，未批准时零下载。核查内容、授权、操作及停止证据后按锁挂入。拒绝不完整、循环和多余的依赖 |
| H、I | [任务目录](../../tests/engineering/workbench.test.ts) | 受控 clangd 实际解析 C 和 C++。语言服务、固定技能、MCP 在同一 Runtime 目录下逐次通过正式门禁，撤销和关闭后不可读取 |
| 模型实测 | [N110](N110.md) | 只统计真实模型的合成输入、修复和反馈。原始仓库和底层执行权限不外发 |
